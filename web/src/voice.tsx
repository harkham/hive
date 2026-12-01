// La voix dans le chat : la dictée du navigateur, et la conversation vocale (tu parles, Hive répond à voix haute, puis
// t'écoute de nouveau). Tout passe par le navigateur (Web Speech API) : gratuit, sans service de plus. Chrome envoie le
// son à son service de reconnaissance (Google) ; la voix qui lit est celle du système.
import { useEffect, useRef, useState } from 'react';
import type { ChatMessage } from './api';
import { toSpeech, sentences } from './voice-text';

/**
 * La dictée du navigateur (Web Speech API). Chrome l'a, sur Android comme sur ordinateur : il envoie le son à son
 * service de reconnaissance (Google) et renvoie le texte. Firefox ne l'a pas : le bouton micro n'apparaît pas.
 */
const speechWindow = window as unknown as { SpeechRecognition?: new () => Dictation; webkitSpeechRecognition?: new () => Dictation };
export const SpeechRecognitionApi = speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition;

/** Ce qu'on utilise de SpeechRecognition, absente des types DOM de TypeScript. */
export interface Dictation {
  lang: string;
  interimResults: boolean;
  onresult: ((event: SpeechRecognitionEvent) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

export const DICTATION_ERRORS: Record<string, string> = {
  'not-allowed': 'Micro refusé : autorise-le pour ce site dans le navigateur.',
  'service-not-allowed': 'Micro refusé : autorise-le pour ce site dans le navigateur.',
  'audio-capture': 'Aucun micro trouvé.',
  network: 'La dictée n’a pas pu joindre le service de reconnaissance du navigateur.',
};

/** La conversation vocale a besoin d'entendre (reconnaissance) et de parler (synthèse). */
export const voiceSupported = !!SpeechRecognitionApi && typeof window.speechSynthesis !== 'undefined';

// ---- La voix qui lit : choisie parmi celles de l'appareil, avec sa vitesse (Réglages), gardée dans ce navigateur.
export interface VoicePrefs {
  /** voiceURI d'une voix de l'appareil ; null : la voix française par défaut du système. */
  voiceURI: string | null;
  /** 1 : vitesse normale. */
  rate: number;
}
const PREFS_KEY = 'hive-voix';
const DEFAULT_PREFS: VoicePrefs = { voiceURI: null, rate: 1 };

export function loadVoicePrefs(): VoicePrefs {
  try {
    const saved = JSON.parse(localStorage.getItem(PREFS_KEY) ?? 'null') as Partial<VoicePrefs> | null;
    return { ...DEFAULT_PREFS, ...saved };
  } catch {
    return DEFAULT_PREFS;
  }
}

export function saveVoicePrefs(prefs: VoicePrefs): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // stockage indisponible (navigation privée) : le réglage ne vaut que pour cette page
  }
}

const frenchVoices = () => window.speechSynthesis.getVoices().filter((v) => v.lang.toLowerCase().replace('_', '-').startsWith('fr'));

/** Les voix françaises de l'appareil (la liste arrive parfois après le chargement de la page). */
export function useFrenchVoices(): SpeechSynthesisVoice[] {
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>(() => (typeof window.speechSynthesis === 'undefined' ? [] : frenchVoices()));
  useEffect(() => {
    if (typeof window.speechSynthesis === 'undefined') return;
    const update = () => setVoices(frenchVoices());
    window.speechSynthesis.addEventListener('voiceschanged', update);
    update();
    return () => window.speechSynthesis.removeEventListener('voiceschanged', update);
  }, []);
  return voices;
}

/** Une phrase à lire, avec la voix et la vitesse choisies (la voix française par défaut si celle choisie a disparu). */
function utterance(text: string, prefs: VoicePrefs): SpeechSynthesisUtterance {
  const u = new SpeechSynthesisUtterance(text);
  u.lang = 'fr-FR';
  u.rate = prefs.rate;
  const voice = prefs.voiceURI ? window.speechSynthesis.getVoices().find((v) => v.voiceURI === prefs.voiceURI) : undefined;
  if (voice) {
    u.voice = voice;
    u.lang = voice.lang;
  }
  return u;
}

/** Après ce nombre d'écoutes sans un mot, la conversation s'arrête et le micro est rendu. */
const MAX_SILENT = 3;
const FATAL = new Set(['not-allowed', 'service-not-allowed', 'audio-capture', 'network']);

export type VoiceState = 'ecoute' | 'attente' | 'parle';

export interface VoiceConversation {
  /** null : pas de conversation vocale en cours. */
  state: VoiceState | null;
  /** Ce qui a été entendu (pendant l'écoute, puis la question envoyée). */
  heard: string;
  /** L'exécution qui répond à la dernière question. */
  pending: number | null;
  error?: string;
  start(): void;
  stop(message?: string): void;
  /** Coupe la lecture et réécoute. */
  interrupt(): void;
}

/**
 * La boucle : écouter jusqu'à la pause, envoyer ce qui a été dit, attendre la réponse (l'exécution renvoyée par send),
 * la lire, puis réécouter. Gardée dans la page du chat : la première question crée la conversation, et la page change
 * d'adresse sans que la boucle s'arrête.
 */
export function useVoiceConversation({ send, messages }: { send: (text: string) => Promise<number>; messages: ChatMessage[] | undefined }): VoiceConversation {
  const [state, setState] = useState<VoiceState | null>(null);
  const [heard, setHeard] = useState('');
  const [pending, setPending] = useState<number | null>(null);
  const [error, setError] = useState<string>();
  const active = useRef(false);
  const recognizer = useRef<Dictation>(undefined);
  const awaited = useRef<number | null>(null);
  const silent = useRef(0);
  const lock = useRef<{ release(): Promise<void> }>(undefined);
  // Toujours la dernière version : la boucle vit plus longtemps qu'un rendu.
  const latest = useRef({ send, messages });
  latest.current = { send, messages };

  function stop(message?: string) {
    active.current = false;
    awaited.current = null;
    recognizer.current?.abort();
    recognizer.current = undefined;
    window.speechSynthesis?.cancel();
    lock.current?.release().catch(() => {});
    lock.current = undefined;
    setState(null);
    setPending(null);
    setHeard('');
    setError(message);
  }

  /** Lit un texte phrase par phrase, en français. Se termine à la fin de la lecture, ou quand on la coupe. */
  function speak(text: string): Promise<void> {
    return new Promise((resolve) => {
      const parts = sentences(text);
      if (!active.current || parts.length === 0) return resolve();
      setState('parle');
      const synth = window.speechSynthesis;
      synth.cancel();
      // Relu à chaque réponse : un réglage changé s'applique à la suivante.
      const prefs = loadVoicePrefs();
      parts.forEach((part, i) => {
        const u = utterance(part, prefs);
        u.onend = () => i === parts.length - 1 && resolve();
        u.onerror = () => {
          // Coupée (Interrompre, Terminer) ou en échec : on arrête tout, pour ne pas écouter pendant qu'elle parle encore.
          synth.cancel();
          resolve();
        };
        synth.speak(u);
      });
    });
  }

  function listen() {
    if (!active.current) return;
    const recognition = new SpeechRecognitionApi!();
    recognition.lang = 'fr-FR';
    recognition.interimResults = true;
    let spoken = '';
    let failure: string | undefined;
    recognition.onresult = (event) => {
      spoken = '';
      for (let i = 0; i < event.results.length; i++) spoken += event.results[i]![0]!.transcript;
      setHeard(spoken.trim());
    };
    recognition.onerror = (event) => {
      failure = event.error;
    };
    recognition.onend = () => {
      if (recognizer.current === recognition) recognizer.current = undefined;
      if (!active.current) return;
      const text = spoken.trim();
      if (text) {
        silent.current = 0;
        void ask(text);
      } else if (failure && FATAL.has(failure)) {
        stop(DICTATION_ERRORS[failure]);
      } else if (++silent.current >= MAX_SILENT) {
        stop('Je n’entendais plus rien : conversation vocale arrêtée.');
      } else {
        listen();
      }
    };
    recognizer.current = recognition;
    setHeard('');
    setState('ecoute');
    recognition.start();
  }

  async function ask(text: string) {
    setState('attente');
    try {
      const runId = await latest.current.send(text);
      if (!active.current) return;
      awaited.current = runId;
      setPending(runId);
      checkReply(); // la réponse a pu arriver pendant l'envoi
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      await speak('Je n’ai pas pu envoyer ta question.');
      listen();
    }
  }

  /** La réponse attendue est-elle là ? Si oui, on la lit (ou on dit qu'elle a échoué), puis on réécoute. */
  function checkReply() {
    const runId = awaited.current;
    if (runId === null || !active.current) return;
    const message = latest.current.messages?.find((m) => m.runId === runId);
    if (!message || message.status === 'en_cours') return;
    awaited.current = null;
    setPending(null);
    const text =
      message.status === 'termine'
        ? toSpeech(message.reply ?? '') || 'Réponse sans texte.'
        : message.status === 'annule'
          ? 'La réponse a été arrêtée.'
          : 'Je n’ai pas pu répondre. Le détail est dans le chat.';
    void speak(text).then(listen);
  }

  useEffect(checkReply, [messages]);

  // Quitter le chat, ou passer l'app en arrière-plan, coupe le micro et la voix.
  useEffect(() => {
    const hidden = () => document.visibilityState === 'hidden' && active.current && stop('Conversation vocale arrêtée : l’app est passée en arrière-plan.');
    document.addEventListener('visibilitychange', hidden);
    return () => {
      document.removeEventListener('visibilitychange', hidden);
      if (active.current) stop();
    };
  }, []);

  function start() {
    active.current = true;
    silent.current = 0;
    setError(undefined);
    // L'écran reste allumé pendant la conversation (si le navigateur le permet).
    (navigator as Navigator & { wakeLock?: { request(type: 'screen'): Promise<{ release(): Promise<void> }> } }).wakeLock
      ?.request('screen')
      .then((l) => (lock.current = l))
      .catch(() => {});
    // Dit pendant l'appui : le navigateur autorise alors la voix pour les réponses, lues plus tard.
    void speak('Je t’écoute.').then(listen);
  }

  return {
    state,
    heard,
    pending,
    error,
    start,
    stop,
    interrupt: () => window.speechSynthesis.cancel(),
  };
}

const LABEL: Record<VoiceState, string> = {
  ecoute: 'Je t’écoute…',
  attente: 'Hive réfléchit…',
  parle: 'Hive parle…',
};

/** À la place de la zone de saisie pendant une conversation vocale. */
export function VoicePanel({ voice, activity }: { voice: VoiceConversation; activity: string[] }) {
  if (!voice.state) return null;
  const speaking = voice.state === 'parle';
  return (
    <div className={`voice-panel ${voice.state}`} role="region" aria-label="Conversation vocale">
      <button
        type="button"
        className="voice-orb"
        onClick={speaking ? voice.interrupt : undefined}
        aria-label={speaking ? 'Interrompre Hive' : LABEL[voice.state]}
        tabIndex={speaking ? 0 : -1}
      >
        <span aria-hidden />
      </button>
      <div className="voice-text" aria-live="polite">
        <p className="voice-state">{LABEL[voice.state]}</p>
        {voice.heard && <p className="voice-heard">« {voice.heard} »</p>}
        {voice.state === 'attente' && activity.length > 0 && <p className="voice-activity">{activity.at(-1)}</p>}
      </div>
      <div className="voice-actions">
        {speaking && <button onClick={voice.interrupt}>Interrompre</button>}
        <button className="danger" onClick={() => voice.stop()}>
          Terminer
        </button>
      </div>
    </div>
  );
}

const rateLabel = (rate: number) => `×${rate.toFixed(2).replace(/0$/, '').replace(/\.0$/, '').replace('.', ',')}`;

/** La voix et la vitesse choisies pour cet appareil, et de quoi les changer (gardées tout de suite). */
export function useVoicePrefs(): [VoicePrefs, (patch: Partial<VoicePrefs>) => void] {
  const [prefs, setPrefs] = useState(loadVoicePrefs);
  const update = (patch: Partial<VoicePrefs>) =>
    setPrefs((current) => {
      const next = { ...current, ...patch };
      saveVoicePrefs(next);
      return next;
    });
  return [prefs, update];
}

/** En une ligne, pour les Réglages : « Google français (en ligne), vitesse ×1,2 ». */
export function voiceSummary(prefs: VoicePrefs, voices: SpeechSynthesisVoice[]): string {
  const voice = voices.find((v) => v.voiceURI === prefs.voiceURI);
  return `${voice ? `${voice.name}${voice.localService ? '' : ' (en ligne)'}` : 'Voix française par défaut'}, vitesse ${rateLabel(prefs.rate)}`;
}

/** La voix (parmi celles de l'appareil) et la vitesse de lecture, avec un essai. */
export function VoiceFields({ prefs, voices, onChange }: { prefs: VoicePrefs; voices: SpeechSynthesisVoice[]; onChange: (patch: Partial<VoicePrefs>) => void }) {
  const tryIt = () => {
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(utterance('Bonjour, je suis Hive. Voici ma voix, à cette vitesse.', prefs));
  };
  return (
    <>
      <div className="row voice-fields">
        <label className="field">
          <span>Voix</span>
          <select value={prefs.voiceURI ?? ''} onChange={(e) => onChange({ voiceURI: e.target.value || null })}>
            <option value="">Voix française par défaut</option>
            {voices.map((v) => (
              <option key={v.voiceURI} value={v.voiceURI}>
                {v.name}
                {v.localService ? '' : ' (en ligne)'}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Vitesse : {rateLabel(prefs.rate)}</span>
          <input type="range" min={0.7} max={1.6} step={0.05} value={prefs.rate} onChange={(e) => onChange({ rate: Number(e.target.value) })} />
        </label>
        <button onClick={tryIt}>Écouter</button>
      </div>
      <p className="muted small">
        Pour cet appareil. Les voix « en ligne » sont souvent les plus naturelles ; sur Android, d’autres s’installent gratuitement dans les
        réglages du téléphone, à « Synthèse vocale » (moteur Google, français), puis recharge cette page.
      </p>
    </>
  );
}
