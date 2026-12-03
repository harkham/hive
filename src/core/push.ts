// Les notifications sur ton téléphone, avec Web Push, le standard des navigateurs.
//
// Ton navigateur s'abonne (page Réglages) et donne une adresse chez son service de push (Google pour Chrome). Hive y
// envoie chaque notification chiffrée de bout en bout avec les clés de l'abonnement : Google la transmet sans pouvoir
// la lire. Hive signe ses envois avec une paire de clés VAPID, créée au premier usage et rangée dans le coffre.
// Seule la sortie HTTPS du serveur sert : rien à ouvrir vers l'extérieur.
import { createHash } from 'node:crypto';
import webpush from 'web-push';
import { db, now, parseJson } from './db.ts';
import { getSecret, setSecret } from './vault.ts';

export type PushTopic = 'validation' | 'chat' | 'erreur' | 'agent' | 'scenario';

export const TOPICS: Array<{ id: PushTopic; label: string }> = [
  { id: 'validation', label: 'Actions à valider' },
  { id: 'chat', label: 'Réponses de Hive, quand tu n’es pas dans la conversation' },
  { id: 'erreur', label: 'Erreurs des agents planifiés' },
  { id: 'agent', label: 'Messages des agents (outil notifier)' },
  { id: 'scenario', label: 'Fin des scénarios, avec leur résultat' },
];

/** Ce que reçoit le service worker du téléphone (web/public/sw.js). */
export interface PushMessage {
  title: string;
  body: string;
  /** Page de Hive ouverte au toucher, ex. « #/validations ». */
  url: string;
  /** Une notification avec le même tag remplace la précédente au lieu de s'empiler. */
  tag?: string;
}

/** Une notification envoyée, gardée pour la page Notifications. */
export interface SentNotification {
  id: number;
  topic: PushTopic;
  title: string;
  body: string;
  url: string;
  /** Appareils dont le service de push (Google pour Chrome) a accepté l'envoi : Hive ne voit pas plus loin. */
  sent: number;
  failed: number;
  created_at: string;
  read_at: string | null;
}

/** Les plus anciennes sont effacées au-delà. */
const KEPT_NOTIFICATIONS = 200;

export interface PushDevice {
  id: string;
  label: string;
  topics: PushTopic[];
  created_at: string;
  last_success_at: string | null;
  last_error: string | null;
}

// Le « contact » demandé par le standard VAPID, transmis au service de push. Par défaut une adresse neutre, pour ne
// rien révéler de toi ; HIVE_PUSH_CONTACT (mailto: ou https:) permet d'en donner une vraie.
const CONTACT = process.env.HIVE_PUSH_CONTACT || 'mailto:notifications@hive.invalid';

function vapidKeys(): { publicKey: string; privateKey: string } {
  const publicKey = getSecret('push.vapid_public');
  const privateKey = getSecret('push.vapid_private');
  if (publicKey && privateKey) return { publicKey, privateKey };
  const keys = webpush.generateVAPIDKeys();
  setSecret('push.vapid_public', keys.publicKey);
  setSecret('push.vapid_private', keys.privateKey);
  return keys;
}

/** La clé publique que le navigateur demande pour s'abonner. */
export const pushPublicKey = (): string => vapidKeys().publicKey;

export const deviceId = (endpoint: string): string => createHash('sha256').update(endpoint).digest('hex').slice(0, 16);

type Row = Omit<PushDevice, 'topics'> & { topics: string; endpoint: string; p256dh: string; auth: string };
const toDevice = ({ endpoint: _e, p256dh: _p, auth: _a, topics, ...rest }: Row): PushDevice => ({
  ...rest,
  topics: parseJson<PushTopic[]>(topics) ?? [],
});

export function listDevices(): PushDevice[] {
  return (db().prepare('SELECT * FROM push_devices ORDER BY created_at').all() as unknown as Row[]).map(toDevice);
}

export function saveDevice(input: {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  label: string;
  topics: PushTopic[];
}): PushDevice {
  const id = deviceId(input.endpoint);
  db()
    .prepare(
      `INSERT INTO push_devices (id, endpoint, p256dh, auth, label, topics, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth, label = excluded.label, topics = excluded.topics`,
    )
    .run(id, input.endpoint, input.keys.p256dh, input.keys.auth, input.label, JSON.stringify(input.topics), now());
  return listDevices().find((d) => d.id === id)!;
}

export function setDeviceTopics(id: string, topics: PushTopic[]): void {
  const { changes } = db().prepare('UPDATE push_devices SET topics = ? WHERE id = ?').run(JSON.stringify(topics), id);
  if (!changes) throw new Error('Appareil introuvable');
}

export function deleteDevice(id: string): void {
  db().prepare('DELETE FROM push_devices WHERE id = ?').run(id);
}

// L'envoi réel. Remplaçable par les tests, pour ne rien envoyer.
type Sender = (
  subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
  payload: string,
  options: webpush.RequestOptions,
) => Promise<unknown>;
let sender: Sender = (subscription, payload, options) => webpush.sendNotification(subscription, payload, options);
export function setPushSender(next: Sender): void {
  sender = next;
}

/** Envoie à chaque appareil abonné à ce sujet (ou à un seul appareil). Un abonnement expiré est oublié. */
export async function sendPush(topic: PushTopic | null, message: PushMessage, onlyDevice?: string): Promise<{ sent: number; failed: number }> {
  // Gardée dans Hive avant tout envoi, même sans appareil abonné à ce sujet ; la notification de test d'un appareil, non.
  const recorded = onlyDevice || topic === null ? null : recordNotification(topic, message);
  const rows = (db().prepare('SELECT * FROM push_devices').all() as unknown as Row[]).filter((row) =>
    onlyDevice ? row.id === onlyDevice : topic !== null && (parseJson<PushTopic[]>(row.topics) ?? []).includes(topic),
  );
  if (rows.length === 0) return { sent: 0, failed: 0 };

  const { publicKey, privateKey } = vapidKeys();
  const options: webpush.RequestOptions = {
    vapidDetails: { subject: CONTACT, publicKey, privateKey },
    TTL: 6 * 3600, // gardée 6 heures par le service de push si le téléphone est éteint
    // Priorité haute pour ce qui attend l'utilisateur maintenant : en priorité normale, Android peut retenir la
    // notification tant que le téléphone est en veille (constaté avec un message de l'agent Dépenses, jamais affiché).
    urgency: topic === 'validation' || topic === 'agent' || topic === null ? 'high' : 'normal',
  };
  let sent = 0;
  let failed = 0;
  for (const row of rows) {
    try {
      await sender({ endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth } }, JSON.stringify(message), options);
      db().prepare('UPDATE push_devices SET last_success_at = ?, last_error = NULL WHERE id = ?').run(now(), row.id);
      sent++;
    } catch (error) {
      failed++;
      const status = (error as { statusCode?: number }).statusCode;
      const text = error instanceof Error ? error.message : String(error);
      // Dans les journaux aussi : last_error est effacé au prochain envoi réussi.
      console.error(`[notifications] « ${message.title} » non remise à ${row.label} : ${`${status ?? ''} ${text}`.trim()}`);
      // 404 ou 410 : l'abonnement n'existe plus (notifications coupées, appli désinstallée).
      if (status === 404 || status === 410) deleteDevice(row.id);
      else db().prepare('UPDATE push_devices SET last_error = ? WHERE id = ?').run(`${status ?? ''} ${text}`.trim(), row.id);
    }
  }
  if (recorded !== null) db().prepare('UPDATE notifications SET sent = ?, failed = ? WHERE id = ?').run(sent, failed, recorded);
  return { sent, failed };
}

function recordNotification(topic: PushTopic, message: PushMessage): number {
  const { lastInsertRowid } = db()
    .prepare('INSERT INTO notifications (topic, title, body, url, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(topic, message.title, message.body, message.url, now());
  const id = Number(lastInsertRowid);
  db().prepare('DELETE FROM notifications WHERE id <= ?').run(id - KEPT_NOTIFICATIONS);
  return id;
}

export function listNotifications(): SentNotification[] {
  return db().prepare('SELECT * FROM notifications ORDER BY id DESC').all() as unknown as SentNotification[];
}

export function countUnreadNotifications(): number {
  return (db().prepare('SELECT COUNT(*) AS n FROM notifications WHERE read_at IS NULL').get() as { n: number }).n;
}

/** Jusqu'à la dernière affichée : une notification arrivée entre-temps reste à voir. */
export function markNotificationsRead(upTo: number): void {
  db().prepare('UPDATE notifications SET read_at = ? WHERE read_at IS NULL AND id <= ?').run(now(), upTo);
}

/** Envoie sans attendre : une notification ratée ne doit jamais faire échouer ce qui l'a déclenchée. */
export function notify(topic: PushTopic, message: PushMessage): void {
  sendPush(topic, message).catch((error) => console.error('[notifications]', error));
}
