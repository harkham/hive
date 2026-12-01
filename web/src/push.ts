// L'app installable et les notifications, côté navigateur : service worker, installation, abonnement Web Push.
import { useEffect, useState } from 'react';

/** L'événement par lequel Chrome propose d'installer l'app (pas encore dans les types du DOM). */
interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

let installEvent: BeforeInstallPromptEvent | null = null;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((listener) => listener());

/** Au démarrage de l'interface : enregistre le service worker et écoute ce qu'il demande. */
export function startPwa(): void {
  if (!('serviceWorker' in navigator)) return;
  navigator.serviceWorker.register('/sw.js').catch((error) => console.warn('Service worker non enregistré :', error));
  // Une notification touchée alors que Hive est déjà ouvert : on va sur la bonne page sans recharger.
  navigator.serviceWorker.addEventListener('message', (event) => {
    if (event.data?.type === 'ouvrir' && typeof event.data.hash === 'string') window.location.hash = event.data.hash;
  });
  // Chrome propose l'installation par un événement qu'on garde pour le bouton « Installer » des Réglages.
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    installEvent = event as BeforeInstallPromptEvent;
    changed();
  });
  window.addEventListener('appinstalled', () => {
    installEvent = null;
    changed();
  });
}

const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches;

/** Peut-on proposer l'installation, et l'interface tourne-t-elle déjà comme une app ? */
export function useInstall() {
  const [, setTick] = useState(0);
  useEffect(() => {
    const listener = () => setTick((n) => n + 1);
    listeners.add(listener);
    return () => void listeners.delete(listener);
  }, []);
  return {
    installed: isStandalone(),
    canInstall: installEvent !== null,
    async install() {
      if (!installEvent) return;
      await installEvent.prompt();
      await installEvent.userChoice;
      installEvent = null;
      changed();
    },
  };
}

export const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

export async function currentSubscription(): Promise<PushSubscription | null> {
  if (!pushSupported()) return null;
  const registration = await navigator.serviceWorker.getRegistration();
  return (await registration?.pushManager.getSubscription()) ?? null;
}

const toBase64Url = (buffer: ArrayBuffer) =>
  btoa(String.fromCharCode(...new Uint8Array(buffer)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');

function fromBase64Url(text: string): Uint8Array<ArrayBuffer> {
  const base64 = text.replaceAll('-', '+').replaceAll('_', '/') + '='.repeat((4 - (text.length % 4)) % 4);
  return Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
}

/**
 * Demande l'autorisation, puis abonne ce navigateur avec la clé publique de Hive. Un abonnement fait avec une autre
 * clé (le serveur en a changé) est remplacé.
 */
export async function subscribe(publicKey: string): Promise<PushSubscription> {
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') throw new Error('Notifications refusées : autorise-les pour Hive dans les réglages du site.');
  const registration = await navigator.serviceWorker.ready;
  const existing = await registration.pushManager.getSubscription();
  const key = existing?.options.applicationServerKey;
  if (existing && key && toBase64Url(key) === publicKey) return existing;
  await existing?.unsubscribe();
  return registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: fromBase64Url(publicKey) });
}

/** Le même identifiant que le serveur (src/core/push.ts) : début de l'empreinte SHA-256 de l'endpoint. */
export async function deviceIdOf(endpoint: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(endpoint));
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, 16);
}

/** Un nom lisible pour cet appareil, ex. « Android, Chrome ». */
export function deviceLabel(): string {
  const ua = navigator.userAgent;
  const system = /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iPhone' : /Mac/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : 'Linux';
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'navigateur';
  return `${system}, ${browser}`;
}
