// Le chat principal : tu parles à Hive (agent « hive », harnais « chat »), qui répond avec le carnet et le web et confie le reste à tes
// agents. Chaque message est une exécution (lien « Journal ») ; les tâches confiées apparaissent sous la réponse.
import { useEffect, useRef, useState } from 'react';
import { api, chatApi, type ChatMessage, type ConversationDetail, type Overview } from '../api';
import { Markdown } from '../markdown';
import { ago, duration, ErrorBox, go, HexGlyph, Icon, Logo, useData, usd } from '../lib';

export function ChatPage({ id, overview }: { id?: number; overview?: Overview }) {
  const { data: conversations, reload: reloadList } = useData(chatApi.conversations, [id]);
  const [detail, setDetail] = useState<ConversationDetail>();
  const [error, setError] = useState<string>();
  // Recharge la conversation tout de suite (après l'envoi d'un message), sans attendre le prochain passage.
  const refresh = useRef<() => void>(undefined);

  // Charge la conversation, puis la suit chaque seconde tant que Hive travaille.
  useEffect(() => {
    setDetail(undefined);
    setError(undefined);
    if (id === undefined) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      try {
        const next = await chatApi.conversation(id, document.visibilityState === 'visible');
        if (stopped) return;
        setDetail(next);
        setError(undefined);
        if (next.busy) timer = setTimeout(load, 1000);
        else void reloadList();
      } catch (e) {
        if (!stopped) setError(e instanceof Error ? e.message : String(e));
      }
    };
    void load();
    refresh.current = () => {
      clearTimeout(timer);
      void load();
    };
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [id]);

  async function send(message: string) {
    if (id === undefined) {
      const started = await chatApi.start(message);
      go(`/chat/${started.id}`);
    } else {
      await chatApi.send(id, message);
      refresh.current?.();
    }
  }

  async function remove() {
    if (id === undefined) return;
    await chatApi.remove(id);
    go('/chat');
  }

  const busy = detail?.busy ?? false;
  // Sur téléphone, la liste des conversations est un panneau qu'on ouvre depuis la barre du chat.
  const [listOpen, setListOpen] = useState(false);
  useEffect(() => setListOpen(false), [id]);

  return (
    <div className="chat-page">
      <header className="page-head hex-field chat-page-head">
        <div>
          <h1>Chat</h1>
          <p className="lead">Pose une question ou confie une tâche. Hive répond avec le carnet et le web, et passe la main à tes agents quand il le faut.</p>
        </div>
        {id !== undefined && (
          <a className="button primary" href="#/chat">
            <Icon name="plus" size={16} />
            Nouvelle conversation
          </a>
        )}
      </header>

      {/* Téléphone : une barre fine à la place de l'en-tête. */}
      <div className="chat-bar">
        <button className="ghost" aria-expanded={listOpen} aria-controls="chat-list" aria-label="Conversations" onClick={() => setListOpen(!listOpen)}>
          <Icon name="history" size={20} />
        </button>
        <span className="chat-bar-title">{id === undefined ? 'Nouvelle conversation' : (detail?.conversation.title ?? '')}</span>
        {id !== undefined && (
          <a className="button ghost" href="#/chat" aria-label="Nouvelle conversation">
            <Icon name="plus" size={20} />
          </a>
        )}
      </div>

      <div className={`chat${listOpen ? ' list-open' : ''}`}>
        <nav className="chat-list" id="chat-list" aria-label="Conversations">
          {(conversations ?? []).map((c) => (
            <a key={c.id} href={`#/chat/${c.id}`} className={c.id === id ? 'active' : ''} aria-current={c.id === id ? 'page' : undefined}>
              <span className="chat-list-title">{c.title}</span>
              <span className="chat-list-when">{ago(c.updated_at)}</span>
            </a>
          ))}
          {conversations?.length === 0 && <p className="muted small">Tes conversations apparaîtront ici.</p>}
          {id !== undefined && (
            <div className="chat-list-foot">
              <DeleteButton onDelete={remove} />
            </div>
          )}
        </nav>

        <section className="chat-thread" aria-live="polite">
          {id === undefined ? <Welcome conversations={conversations ?? []} /> : detail ? <Thread detail={detail} onDelete={remove} /> : null}
          <ErrorBox message={error} />
          {overview?.apiKey === 'aucune' && (
            <a className="attention" href="#/reglages">
              <Icon name="key" />
              <span>Ajoute ta clé API Claude pour que Hive puisse répondre</span>
              <span className="attention-cta">Réglages</span>
            </a>
          )}
          <Composer busy={busy} onSend={send} autoFocus key={id ?? 'nouvelle'} />
        </section>
      </div>
    </div>
  );
}

/** Supprimer la conversation ouverte : un premier appui demande confirmation. */
function DeleteButton({ onDelete }: { onDelete: () => void }) {
  const [confirming, setConfirming] = useState(false);
  return (
    <button className={confirming ? 'danger' : 'ghost'} onClick={() => (confirming ? onDelete() : setConfirming(true))} onBlur={() => setConfirming(false)}>
      {confirming ? 'Confirmer la suppression' : 'Supprimer cette conversation'}
    </button>
  );
}

/**
 * Une nouvelle conversation, et l'écran d'ouverture de l'app sur téléphone : une invitation courte, les dernières
 * conversations à reprendre d'un toucher, et les agents repliés (ceux à qui Hive peut passer la main).
 */
function Welcome({ conversations }: { conversations: Array<{ id: number; title: string; updated_at: string }> }) {
  const { data: agents } = useData(api.agents, []);
  const others = (agents ?? []).filter((a) => a.id !== 'hive' && !a.error);
  const recent = conversations.slice(0, 3);
  return (
    <div className="chat-welcome">
      <Logo size={40} />
      <h2>Une question, une tâche ?</h2>
      <p>Hive répond avec le carnet et le web, et passe la main à tes agents quand il le faut.</p>
      {recent.length > 0 && (
        <nav className="chat-recent" aria-label="Reprendre une conversation">
          <h3>Reprendre</h3>
          {recent.map((c) => (
            <a key={c.id} href={`#/chat/${c.id}`}>
              <span>{c.title}</span>
              <small>{ago(c.updated_at)}</small>
            </a>
          ))}
        </nav>
      )}
      {others.length > 0 && (
        <details className="chat-agents">
          <summary>
            {others.length} agent{others.length > 1 ? 's peuvent' : ' peut'} prendre le relais
          </summary>
          <ul>
            {others.map((a) => (
              <li key={a.id}>
                <strong>{a.name}</strong> {a.description}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

function Thread({ detail, onDelete }: { detail: ConversationDetail; onDelete: () => void }) {
  const end = useRef<HTMLDivElement>(null);
  const last = detail.messages.at(-1);
  // Descend en bas à chaque nouveau message, nouvelle étape ou réponse.
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end', behavior: 'smooth' });
  }, [detail.messages.length, last?.activity.length, last?.status]);

  return (
    <>
      <div className="chat-thread-head">
        <h2>{detail.conversation.title}</h2>
        <DeleteButton onDelete={onDelete} />
      </div>
      <ol className="chat-messages">
        {detail.messages.map((m) => (
          <Exchange key={m.runId} message={m} agentName={detail.agent.name} />
        ))}
      </ol>
      <div ref={end} />
    </>
  );
}

function Exchange({ message: m, agentName }: { message: ChatMessage; agentName: string }) {
  const working = m.status === 'en_cours';
  return (
    <li className="exchange">
      <div className="chat-you">{m.message}</div>
      <div className={`chat-reply ${m.status}`}>
        <div className="chat-reply-who">
          <HexGlyph state={working ? 'running' : m.status === 'erreur' ? 'error' : 'scheduled'} size={16} />
          <span>{agentName}</span>
        </div>
        {working && (
          <ul className="chat-activity">
            {m.activity.length === 0 && <li>Réfléchit…</li>}
            {m.activity.map((step, i) => (
              <li key={i} className={i === m.activity.length - 1 ? 'current' : ''}>
                {step}
              </li>
            ))}
          </ul>
        )}
        {m.reply && <Markdown text={m.reply} />}
        {m.status === 'termine' && !m.reply && <p className="muted">(Terminé, sans réponse écrite.)</p>}
        {m.error && (
          <p className="chat-error">
            {m.status === 'annule' ? 'Arrêté.' : m.status === 'interrompu' ? 'Interrompu par un redémarrage du serveur.' : m.error} Tu peux renvoyer ton
            message.
          </p>
        )}
        <div className="chat-meta">
          {m.delegations.map((d) => (
            <a key={d.runId} className="badge claude" href={`#/runs/${d.runId}`} title="Voir le journal de cette tâche">
              {d.status === 'en_cours' ? `${d.agentName} travaille…` : `Confiée à ${d.agentName}`}
            </a>
          ))}
          <a href={`#/runs/${m.runId}`}>Journal</a>
          {!working && <span>{duration(m.startedAt, m.endedAt)}</span>}
          {m.costUsd > 0 && <span>{usd(m.costUsd)}</span>}
        </div>
      </div>
    </li>
  );
}

/**
 * La dictée du navigateur (Web Speech API). Chrome l'a, sur Android comme sur ordinateur : il envoie le son à son
 * service de reconnaissance (Google) et renvoie le texte. Firefox ne l'a pas : le bouton micro n'apparaît pas.
 */
const speechWindow = window as unknown as { SpeechRecognition?: new () => Dictation; webkitSpeechRecognition?: new () => Dictation };
const SpeechRecognitionApi = speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition;

/** Ce qu'on utilise de SpeechRecognition, absente des types DOM de TypeScript. */
interface Dictation {
  lang: string;
  interimResults: boolean;
  onresult: ((event: SpeechRecognitionEvent) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

const DICTATION_ERRORS: Record<string, string> = {
  'not-allowed': 'Micro refusé : autorise-le pour ce site dans le navigateur.',
  'service-not-allowed': 'Micro refusé : autorise-le pour ce site dans le navigateur.',
  'audio-capture': 'Aucun micro trouvé.',
  network: 'La dictée n’a pas pu joindre le service de reconnaissance du navigateur.',
};

function Composer({ busy, onSend, autoFocus }: { busy: boolean; onSend: (message: string) => Promise<void>; autoFocus?: boolean }) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string>();
  const area = useRef<HTMLTextAreaElement>(null);
  const dictation = useRef<Dictation>(undefined);
  const [listening, setListening] = useState(false);

  // Quitter la page coupe le micro.
  useEffect(() => () => dictation.current?.abort(), []);

  /**
   * Un appui écoute jusqu'à la prochaine pause, un second appui arrête plus tôt. Le texte dicté s'ajoute à ce qui est
   * déjà écrit, et s'affiche au fur et à mesure ; rien ne part sans que tu appuies sur Envoyer.
   */
  function toggleDictation() {
    if (dictation.current) return dictation.current.stop();
    const recognition = new SpeechRecognitionApi!();
    recognition.lang = 'fr-FR';
    recognition.interimResults = true;
    const before = text.trim() ? `${text.trimEnd()} ` : '';
    recognition.onresult = (event) => {
      let spoken = '';
      for (let i = 0; i < event.results.length; i++) spoken += event.results[i]![0]!.transcript;
      setText(before + spoken.trimStart());
    };
    recognition.onerror = (event) => {
      // Pas de parole, ou arrêt volontaire : rien à signaler.
      if (event.error !== 'no-speech' && event.error !== 'aborted') setError(DICTATION_ERRORS[event.error] ?? `Dictée impossible (${event.error}).`);
    };
    recognition.onend = () => {
      dictation.current = undefined;
      setListening(false);
      area.current?.focus();
    };
    dictation.current = recognition;
    setError(undefined);
    setListening(true);
    recognition.start();
  }

  // La zone grandit avec le texte, jusqu'à une dizaine de lignes.
  useEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 260)}px`;
  }, [text]);

  const disabled = busy || sending;
  async function submit() {
    const message = text.trim();
    if (!message || disabled) return;
    dictation.current?.abort();
    setSending(true);
    try {
      await onSend(message);
      setText('');
      setError(undefined);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSending(false);
      area.current?.focus();
    }
  }

  return (
    <div className="chat-composer">
      <ErrorBox message={error} />
      <div className="chat-composer-box">
        <textarea
          ref={area}
          rows={1}
          value={text}
          autoFocus={autoFocus}
          placeholder={listening ? 'Je t’écoute…' : busy ? 'Hive répond…' : 'Écris à Hive'}
          aria-label="Ton message"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void submit();
            }
          }}
        />
        {SpeechRecognitionApi && (
          <button
            className={`ghost dictation${listening ? ' listening' : ''}`}
            onClick={toggleDictation}
            aria-label={listening ? 'Arrêter la dictée' : 'Dicter'}
            aria-pressed={listening}
            title={listening ? 'Arrêter la dictée' : 'Dicter (micro)'}
          >
            <Icon name="mic" size={18} />
          </button>
        )}
        <button className="primary" onClick={submit} disabled={disabled || !text.trim()} aria-label="Envoyer">
          <Icon name="send" size={18} />
        </button>
      </div>
      <p className="chat-composer-hint">Entrée pour envoyer, Maj + Entrée pour aller à la ligne.</p>
    </div>
  );
}
