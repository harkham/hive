// La voix dans le chat : la dictée du navigateur, et la conversation vocale (tu parles, Hive répond à voix haute, puis
// t'écoute de nouveau). Tout passe par le navigateur (Web Speech API) : gratuit, sans service de plus. Chrome envoie le
// son à son service de reconnaissance (Google) ; la voix qui lit est celle du système.
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import type { ChatMessage } from './api';
import { isStopPhrase, toSpeech, sentences } from './voice-text';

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

// ---- La voix qui lit : une voix du serveur (Google ou Piper) ou une voix de l'appareil, avec sa vitesse (Réglages),
// gardée dans ce navigateur.
export interface VoicePrefs {
  /**
   * « piper:<voix> » pour une voix du serveur (Google ou Piper : le préfixe date de Piper, gardé pour les choix déjà
   * enregistrés), le voiceURI d'une voix de l'appareil, ou null : la voix par défaut (la première du serveur, s'il
   * répond ; sinon la voix française de l'appareil).
   */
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

/** Une voix du serveur : de Google (Chirp 3 HD, avec une clé enregistrée) ou de Piper. */
export interface ServerVoice {
  id: string;
  nom: string;
  source: 'google' | 'piper';
}
const whereOf = (voice: ServerVoice) => (voice.source === 'google' ? 'Google' : 'sur ton serveur');
let serverList: Promise<ServerVoice[]> | undefined;
/**
 * Les voix du serveur, Google d'abord (demandées une fois, ou de nouveau après un changement de la clé Google) ; aucune
 * si le serveur n'en a pas ou ne répond pas.
 */
export function serverVoices(refresh = false): Promise<ServerVoice[]> {
  if (refresh) serverList = undefined;
  serverList ??= fetch('/api/voix')
    .then((r) => (r.ok ? (r.json() as Promise<{ voix: ServerVoice[] }>) : { voix: [] }))
    .then((data) => data.voix)
    .catch(() => []);
  return serverList;
}

/** Les voix du serveur, et de quoi les redemander (la clé Google vient d'être enregistrée ou retirée). */
export function useServerVoices(): [ServerVoice[], () => void] {
  const [voices, setVoices] = useState<ServerVoice[]>([]);
  const reload = () => void serverVoices(true).then(setVoices);
  useEffect(() => {
    void serverVoices().then(setVoices);
  }, []);
  return [voices, reload];
}

/** Coupe ce qui est en train d'être dit, quelle que soit la voix. */
let stopCurrent: (() => void) | null = null;
export function cancelSpeech(): void {
  const stop = stopCurrent;
  stopCurrent = null;
  stop?.();
  if (typeof window.speechSynthesis !== 'undefined') window.speechSynthesis.cancel();
}

/**
 * Dit un texte, phrase par phrase, avec la voix choisie : une voix du serveur si c'est elle (ou par défaut s'il répond), sinon la voix de
 * l'appareil. Se termine à la fin de la lecture, ou quand on la coupe (cancelSpeech).
 */
export async function say(text: string, prefs: VoicePrefs = loadVoicePrefs()): Promise<void> {
  cancelSpeech();
  const parts = sentences(text);
  if (parts.length === 0) return;
  const server = await serverVoices();
  const chosen = prefs.voiceURI?.startsWith('piper:') ? prefs.voiceURI.slice('piper:'.length) : prefs.voiceURI === null ? server[0]?.id : undefined;
  if (chosen && server.some((v) => v.id === chosen)) {
    try {
      return await sayWithServer(parts, chosen, prefs.rate);
    } catch {
      // Le serveur n'a pas répondu pour la première phrase : la voix de l'appareil prend le relais.
    }
  }
  return sayWithDevice(parts, prefs);
}

/** Une voix du serveur : chaque phrase lui est demandée pendant que la précédente se lit. */
function sayWithServer(parts: string[], voice: string, rate: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const controller = new AbortController();
    const urls: string[] = [];
    let audio: HTMLAudioElement | undefined;
    let wake: (() => void) | undefined;
    let stopped = false;
    const finish = () => {
      stopped = true;
      controller.abort();
      audio?.pause();
      wake?.();
      urls.forEach((url) => URL.revokeObjectURL(url));
      resolve();
    };
    stopCurrent = finish;
    const fetchPart = (i: number) =>
      fetch('/api/voix/parler', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ texte: parts[i], voix: voice, vitesse: rate }),
        signal: controller.signal,
      })
        .then((r) => {
          if (!r.ok) throw new Error(`Voix du serveur : ${r.status}`);
          return r.blob();
        })
        .then((blob) => {
          const url = URL.createObjectURL(blob);
          urls.push(url);
          return url;
        });
    void (async () => {
      let next = fetchPart(0);
      for (let i = 0; i < parts.length; i++) {
        let url: string;
        try {
          url = await next;
        } catch (error) {
          if (stopped) return;
          if (stopCurrent === finish) stopCurrent = null;
          if (i === 0) return reject(error);
          return finish();
        }
        if (stopped) return;
        if (i + 1 < parts.length) {
          next = fetchPart(i + 1);
          next.catch(() => {}); // une erreur est traitée au tour suivant
        }
        audio = new Audio(url);
        const played = await new Promise<boolean>((done) => {
          wake = () => done(true);
          audio!.onended = () => done(true);
          audio!.onerror = () => done(true);
          audio!.play().then(
            () => {},
            () => done(false),
          );
        });
        // Lecture refusée par le navigateur dès la première phrase : la voix de l'appareil prendra le relais.
        if (!played && i === 0 && !stopped) {
          if (stopCurrent === finish) stopCurrent = null;
          controller.abort();
          return reject(new Error('Lecture refusée par le navigateur'));
        }
        if (stopped) return;
      }
      if (stopCurrent === finish) stopCurrent = null;
      finish();
    })();
  });
}

/** La voix de l'appareil (synthèse du navigateur). */
function sayWithDevice(parts: string[], prefs: VoicePrefs): Promise<void> {
  return new Promise((resolve) => {
    if (typeof window.speechSynthesis === 'undefined') return resolve();
    const synth = window.speechSynthesis;
    stopCurrent = resolve;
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
  /** Ce que Hive a répondu (le texte lu à voix haute), affiché en sous-titre jusqu'à la question suivante. */
  said: string;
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
  const [said, setSaid] = useState('');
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
    cancelSpeech();
    lock.current?.release().catch(() => {});
    lock.current = undefined;
    setState(null);
    setPending(null);
    setHeard('');
    setSaid('');
    setError(message);
  }

  /** Lit un texte avec la voix choisie (réglages relus à chaque réponse). Se termine à la fin, ou quand on la coupe. */
  async function speak(text: string): Promise<void> {
    if (!active.current) return;
    setState('parle');
    await say(text);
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
      if (text && isStopPhrase(text)) {
        // « Terminé », « stop », « au revoir »… : rien n'est envoyé à Hive, il dit au revoir et rend le micro.
        setSaid('À plus tard.');
        void speak('À plus tard.').then(() => active.current && stop());
      } else if (text) {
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
    setSaid('');
    setState('attente');
    try {
      const runId = await latest.current.send(text);
      if (!active.current) return;
      awaited.current = runId;
      setPending(runId);
      checkReply(); // la réponse a pu arriver pendant l'envoi
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setSaid('Je n’ai pas pu envoyer ta question.');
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
    setSaid(text);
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
    said,
    pending,
    error,
    start,
    stop,
    interrupt: cancelSpeech,
  };
}

const LABEL: Record<VoiceState, string> = {
  ecoute: 'Je t’écoute…',
  attente: 'Hive réfléchit…',
  parle: 'Hive parle…',
};

// ---- Le calque de la conversation vocale : par-dessus tout, la trame d'alvéoles en fond, et au centre l'alvéole de
// Hive (pointe en haut, comme le logo) entourée de six autres. Le miel quand c'est à toi (il écoute), le pervenche
// quand c'est Hive (il parle), comme dans le reste de l'interface.

/** Les sommets d'une alvéole de centre (cx, cy) et de rayon r : pointe en haut, ou à plat (start 0, comme la trame). */
const hexPoints = (cx: number, cy: number, r: number, start = -90) =>
  Array.from({ length: 6 }, (_, i) => {
    const a = ((60 * i + start) * Math.PI) / 180;
    return `${(cx + r * Math.cos(a)).toFixed(2)},${(cy + r * Math.sin(a)).toFixed(2)}`;
  }).join(' ');
const CELL = 30;
/** D'un centre à l'autre : deux apothèmes (√3 × 30) et le joint. */
const STEP = 56;
/** Les six voisines, dans le sens des aiguilles d'une montre en partant de la droite. */
const NEIGHBOURS = Array.from({ length: 6 }, (_, i) => hexPoints(STEP * Math.cos((i * Math.PI) / 3), STEP * Math.sin((i * Math.PI) / 3), CELL));
/** Les ondes, à plat : à ce rayon, elles partent du bord de la grappe sans traverser ses alvéoles. */
const WAVE = hexPoints(0, 0, 96, 0);

/** Par-dessus le chat pendant une conversation vocale. Échap ou « Terminer » l'arrête ; le chat garde tout l'échange. */
export function VoiceStage({ voice, activity }: { voice: VoiceConversation; activity: string[] }) {
  const end = useRef<HTMLButtonElement>(null);
  const { state, heard, said } = voice;
  useEffect(() => {
    end.current?.focus();
    const escape = (e: KeyboardEvent) => e.key === 'Escape' && voice.stop();
    document.addEventListener('keydown', escape);
    return () => document.removeEventListener('keydown', escape);
  }, []);
  if (!state) return null;
  const speaking = state === 'parle';
  // Chaque mot entendu allume l'alvéole suivante : la clé change, l'éclat repart (la dictée n'a pas le niveau du micro).
  const words = state === 'ecoute' && heard ? heard.split(/\s+/).length : 0;
  return (
    <div className={`voice-stage ${state}`} role="dialog" aria-modal="true" aria-label="Conversation vocale">
      <button
        type="button"
        className="voice-comb"
        onClick={speaking ? voice.interrupt : undefined}
        aria-label={speaking ? 'Interrompre Hive' : LABEL[state]}
        tabIndex={speaking ? 0 : -1}
      >
        <svg viewBox="-130 -130 260 260" aria-hidden>
          {[0, 1, 2].map((i) => (
            <polygon key={i} className="voice-wave" points={WAVE} style={{ animationDelay: `${i * 0.7}s` }} />
          ))}
          {NEIGHBOURS.map((points, i) => {
            const last = words - 1 - ((((words - 1 - i) % 6) + 6) % 6);
            return (
              <polygon
                key={`${i}-${last}`}
                className={`voice-cell${last >= 0 ? ' lit' : ''}`}
                points={points}
                style={{ '--i': i } as CSSProperties}
              />
            );
          })}
          <polygon className="voice-core-ring" points={hexPoints(0, 0, CELL)} />
          <polygon className="voice-core" points={hexPoints(0, 0, 15)} />
        </svg>
      </button>
      <div className="voice-captions" aria-live="polite">
        <p className="voice-state">{LABEL[state]}</p>
        {state === 'ecoute' && (heard ? <p className="voice-line">{heard}</p> : said && <p className="voice-line past">{said}</p>)}
        {state === 'attente' && heard && <p className="voice-line past">« {heard} »</p>}
        {state === 'attente' && activity.length > 0 && <p className="voice-activity">{activity.at(-1)}</p>}
        {speaking && said && <p className="voice-line hive">{said}</p>}
      </div>
      <div className="voice-actions">
        {speaking && <button onClick={voice.interrupt}>Interrompre</button>}
        <button ref={end} className="danger" onClick={() => voice.stop()}>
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
export function voiceSummary(prefs: VoicePrefs, voices: SpeechSynthesisVoice[], server: ServerVoice[] = []): string {
  const serverVoice = server.find((v) => `piper:${v.id}` === prefs.voiceURI) ?? (prefs.voiceURI === null ? server[0] : undefined);
  const voice = voices.find((v) => v.voiceURI === prefs.voiceURI);
  const name = serverVoice ? `${serverVoice.nom} (${whereOf(serverVoice)})` : voice ? `${voice.name}${voice.localService ? '' : ' (en ligne)'}` : 'Voix française de l’appareil';
  return `${name}, vitesse ${rateLabel(prefs.rate)}`;
}

/** La voix (celles de Google, de Piper, puis de l'appareil) et la vitesse de lecture, avec un essai. */
export function VoiceFields({
  prefs,
  voices,
  server = [],
  onChange,
}: {
  prefs: VoicePrefs;
  voices: SpeechSynthesisVoice[];
  server?: ServerVoice[];
  onChange: (patch: Partial<VoicePrefs>) => void;
}) {
  const groups = [
    { label: 'Voix de Google (Chirp 3 HD)', list: server.filter((v) => v.source === 'google') },
    { label: 'Voix de Hive, sur ton serveur (Piper)', list: server.filter((v) => v.source === 'piper') },
  ];
  const tryIt = () => void say('Bonjour, je suis Hive. Voici ma voix, à cette vitesse.', prefs);
  return (
    <>
      <div className="row voice-fields">
        <label className="field">
          <span>Voix</span>
          <select value={prefs.voiceURI ?? ''} onChange={(e) => onChange({ voiceURI: e.target.value || null })}>
            <option value="">{server[0] ? `Par défaut (${server[0].nom}, ${whereOf(server[0])})` : 'Voix française de l’appareil'}</option>
            {groups.map(
              ({ label, list }) =>
                list.length > 0 && (
                  <optgroup key={label} label={label}>
                    {list.map((v) => (
                      <option key={v.id} value={`piper:${v.id}`}>
                        {v.nom}
                      </option>
                    ))}
                  </optgroup>
                ),
            )}
            {voices.length > 0 && (
              <optgroup label="Voix de cet appareil">
                {voices.map((v) => (
                  <option key={v.voiceURI} value={v.voiceURI}>
                    {v.name}
                    {v.localService ? '' : ' (en ligne)'}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
        </label>
        <label className="field">
          <span>Vitesse : {rateLabel(prefs.rate)}</span>
          <input type="range" min={0.7} max={1.6} step={0.05} value={prefs.rate} onChange={(e) => onChange({ rate: Number(e.target.value) })} />
        </label>
        <button onClick={tryIt}>Écouter</button>
      </div>
      <p className="muted small">
        Pour cet appareil. Les voix de Google sont les plus naturelles : le texte lu part chez Google. Celles de ton serveur (Piper)
        restent chez toi ; celles de l’appareil passent souvent par Google (« en ligne »). Sur Android, d’autres voix de l’appareil
        s’installent dans les réglages du téléphone, à « Synthèse vocale ».
      </p>
    </>
  );
}
