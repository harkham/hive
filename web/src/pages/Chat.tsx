// Le chat principal : tu parles à Hive (agent « hive », harnais « chat »), qui répond avec le carnet et le web et confie le reste à tes
// agents. Chaque message est une exécution (lien « Journal ») ; les tâches confiées apparaissent sous la réponse.
import { useEffect, useRef, useState } from 'react';
import { api, chatApi, type ChatMessage, type ConversationAbout, type ConversationDetail, type Overview } from '../api';
import { Markdown } from '../markdown';
import { ago, duration, ErrorBox, go, HexGlyph, Icon, Logo, useData, usd } from '../lib';
import { DICTATION_ERRORS, SpeechRecognitionApi, useVoiceConversation, VoicePanel, voiceSupported, type Dictation } from '../voice';

export function ChatPage({ id, aboutRunId, overview }: { id?: number; aboutRunId?: number; overview?: Overview }) {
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

  /** Envoie un message (voice : dicté en conversation vocale) et renvoie l'exécution qui y répond. */
  async function send(message: string, attached: File[], voice = false): Promise<number> {
    const files = await Promise.all(attached.map(async (file) => ({ name: file.name, type: file.type, data: await base64Of(file) })));
    if (id === undefined) {
      const started = await chatApi.start(message, files, aboutRunId, voice);
      go(`/chat/${started.id}`);
      return started.runId;
    }
    const { runId } = await chatApi.send(id, message, files, voice);
    refresh.current?.();
    return runId;
  }

  // Conversation vocale : tu parles, Hive répond à voix haute, puis t'écoute de nouveau.
  const voice = useVoiceConversation({ send: (text) => send(text, [], true), messages: detail?.messages });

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
          {id === undefined ? (
            aboutRunId !== undefined ? (
              <ReportIntro runId={aboutRunId} />
            ) : (
              <Welcome />
            )
          ) : detail ? (
            <Thread detail={detail} onDelete={remove} />
          ) : null}
          <ErrorBox message={error} />
          {overview?.apiKey === 'aucune' && (
            <a className="attention" href="#/reglages">
              <Icon name="key" />
              <span>Ajoute ta clé API Claude pour que Hive puisse répondre</span>
              <span className="attention-cta">Réglages</span>
            </a>
          )}
          {voice.state ? (
            <VoicePanel voice={voice} activity={detail?.messages.find((m) => m.runId === voice.pending)?.activity ?? []} />
          ) : (
            <>
              <ErrorBox message={voice.error} />
              <Composer
                busy={busy}
                onSend={(message, files) => send(message, files).then(() => {})}
                onVoice={voiceSupported ? voice.start : undefined}
                autoFocus
                key={id ?? `nouvelle-${aboutRunId ?? ''}`}
                placeholder={id === undefined && aboutRunId !== undefined ? 'Pose ta question sur ce rapport' : undefined}
              />
            </>
          )}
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
 * Une nouvelle conversation, et l'écran d'ouverture de l'app sur téléphone : une invitation courte, et les agents
 * repliés (ceux à qui Hive peut passer la main). Les conversations passées sont derrière le bouton de la barre.
 */
function Welcome() {
  const { data: agents } = useData(api.agents, []);
  const others = (agents ?? []).filter((a) => a.id !== 'hive' && !a.error);
  return (
    <div className="chat-welcome">
      <Logo size={40} />
      <h2>Une question, une tâche ?</h2>
      <p>Hive répond avec le carnet et le web, et passe la main à tes agents quand il le faut.</p>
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

/** Une conversation à propos d'un rapport : d'où il vient, avec un lien vers l'exécution (son journal, sa réponse). */
function AboutReport({ about }: { about: ConversationAbout }) {
  return (
    <a className="chat-about" href={`#/runs/${about.runId}`}>
      <Icon name="history" size={16} />
      <span className="chat-about-text">
        <span>
          Rapport de <strong>{about.agentName}</strong>, {ago(about.startedAt)}
        </span>
        <span className="chat-about-task">{about.task}</span>
      </span>
    </a>
  );
}

/** Nouvelle conversation ouverte avec « Discuter » : le rapport dont elle parle, que Hive aura sous les yeux. */
function ReportIntro({ runId }: { runId: number }) {
  const { data, error } = useData(() => api.run(runId, Number.MAX_SAFE_INTEGER), [runId]);
  const { data: agents } = useData(api.agents, []);
  if (error) return <ErrorBox message={error} />;
  if (!data) return null;
  const { run } = data;
  const agentName = agents?.find((a) => a.id === run.agent_id)?.name ?? run.agent_id;
  return (
    <div className="chat-welcome chat-report-intro">
      <h2>Discuter du rapport</h2>
      <AboutReport about={{ runId: run.id, agentId: run.agent_id, agentName, task: run.task, startedAt: run.started_at }} />
      <p>Hive l’aura sous les yeux, et peut redemander des précisions à {agentName}.</p>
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
      {detail.about && <AboutReport about={detail.about} />}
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
      <div className="chat-you">
        {m.attachments.length > 0 && <FileChips files={m.attachments} />}
        {m.message}
      </div>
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

// Fichiers joints : ce que l'API lit (images, PDF, texte) et les limites du serveur (src/core/attachments.ts).
const ACCEPT = 'image/jpeg,image/png,image/gif,image/webp,application/pdf,text/*,application/json,.md,.csv,.tsv,.json,.log,.yaml,.yml';
const IMAGE_OR_PDF = /^(image\/(jpeg|png|gif|webp)|application\/pdf)$/;
const TEXT_EXTENSION = /\.(txt|md|markdown|csv|tsv|json|log|ya?ml|xml|html|pdf|jpe?g|png|gif|webp)$/i;
const MAX_FILES = 10;
const MAX_TOTAL_BYTES = 20 * 1024 * 1024;

// Comme le serveur : l'extension compte aussi quand le type est donné (un .csv annoncé application/vnd.ms-excel…).
function readable(file: File): boolean {
  return IMAGE_OR_PDF.test(file.type) || file.type.startsWith('text/') || file.type === 'application/json' || TEXT_EXTENSION.test(file.name);
}

function base64Of(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    // « data:<type>;base64,<données> » : on garde les données.
    reader.onload = () => resolve(String(reader.result).split(',', 2)[1] ?? '');
    reader.onerror = () => reject(reader.error ?? new Error(`Lecture impossible : ${file.name}`));
    reader.readAsDataURL(file);
  });
}

function fileSize(bytes: number): string {
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} Ko` : `${(bytes / 1024 / 1024).toFixed(1).replace('.', ',')} Mo`;
}

/** Les fichiers d'un message : envoyés (sous ton message) ou à envoyer (au-dessus de la zone de saisie, avec onRemove). */
function FileChips({ files, onRemove }: { files: Array<{ name: string; size: number }>; onRemove?: (index: number) => void }) {
  return (
    <ul className="chat-files">
      {files.map((file, i) => (
        <li key={`${file.name}-${i}`}>
          <Icon name="clip" size={14} />
          <span className="chat-file-name">{file.name}</span>
          <span className="chat-file-size">{fileSize(file.size)}</span>
          {onRemove && (
            <button className="ghost" onClick={() => onRemove(i)} aria-label={`Retirer ${file.name}`} title="Retirer">
              ×
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

function Composer({
  busy,
  onSend,
  onVoice,
  autoFocus,
  placeholder,
}: {
  busy: boolean;
  onSend: (message: string, files: File[]) => Promise<void>;
  /** Démarre la conversation vocale (absent si le navigateur ne sait pas écouter et parler). */
  onVoice?: () => void;
  autoFocus?: boolean;
  /** À la place de « Écris à Hive ». */
  placeholder?: string;
}) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string>();
  const area = useRef<HTMLTextAreaElement>(null);
  const dictation = useRef<Dictation>(undefined);
  const [listening, setListening] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  const picker = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);

  // Quitter la page coupe le micro.
  useEffect(() => () => dictation.current?.abort(), []);

  /** Ajoute des fichiers (glissés ou choisis), en écartant d'emblée ceux que le serveur refuserait. */
  function addFiles(added: File[]) {
    const refused = added.filter((file) => !readable(file) || file.size === 0);
    const next = [...files, ...added.filter((file) => !refused.includes(file))];
    const total = next.reduce((sum, file) => sum + file.size, 0);
    if (refused.length > 0) {
      setError(`Pas pris en charge : ${refused.map((f) => f.name).join(', ')}. Images (JPEG, PNG, GIF, WebP), PDF et fichiers texte seulement.`);
    } else if (next.length > MAX_FILES) {
      setError(`${MAX_FILES} fichiers au plus par message.`);
    } else if (total > MAX_TOTAL_BYTES) {
      setError(`Fichiers trop lourds : ${MAX_TOTAL_BYTES / 1024 / 1024} Mo au plus par message.`);
    } else {
      setError(undefined);
    }
    if (next.length <= MAX_FILES && total <= MAX_TOTAL_BYTES) setFiles(next);
    area.current?.focus();
  }

  // Glisser-déposer n'importe où sur la page. Sans ça, un fichier lâché à côté de la zone serait ouvert par le
  // navigateur, et la page quittée. Écouté une fois pour toutes : le compteur d'entrées doit survivre aux rendus
  // (chaque élément survolé envoie son dragenter avant le dragleave du précédent).
  const latestAddFiles = useRef(addFiles);
  latestAddFiles.current = addFiles;
  useEffect(() => {
    let depth = 0;
    const withFiles = (e: DragEvent) => e.dataTransfer?.types.includes('Files') ?? false;
    const enter = (e: DragEvent) => {
      if (!withFiles(e)) return;
      depth++;
      setDragging(true);
    };
    const over = (e: DragEvent) => {
      if (withFiles(e)) e.preventDefault();
    };
    const leave = (e: DragEvent) => {
      if (!withFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDragging(false);
    };
    const drop = (e: DragEvent) => {
      if (!withFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setDragging(false);
      latestAddFiles.current([...(e.dataTransfer?.files ?? [])]);
    };
    window.addEventListener('dragenter', enter);
    window.addEventListener('dragover', over);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragenter', enter);
      window.removeEventListener('dragover', over);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('drop', drop);
    };
  }, []);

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
      await onSend(message, files);
      setText('');
      setFiles([]);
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
      {dragging && (
        <div className="chat-drop" aria-hidden>
          Dépose tes fichiers pour les joindre
        </div>
      )}
      <ErrorBox message={error} />
      {files.length > 0 && (
        <FileChips
          files={files}
          onRemove={(i) => {
            setFiles(files.filter((_, j) => j !== i));
            setError(undefined);
          }}
        />
      )}
      <div className="chat-composer-box">
        <textarea
          ref={area}
          rows={1}
          value={text}
          autoFocus={autoFocus}
          placeholder={
            listening
              ? 'Je t’écoute…'
              : sending && files.length > 0
                ? 'Envoi des fichiers…'
                : busy
                  ? 'Hive répond…'
                  : files.length > 0
                    ? 'Que doit faire Hive de ces fichiers ?'
                    : (placeholder ?? 'Écris à Hive')
          }
          aria-label="Ton message"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void submit();
            }
          }}
        />
        <input
          ref={picker}
          type="file"
          multiple
          hidden
          accept={ACCEPT}
          onChange={(e) => {
            addFiles([...(e.target.files ?? [])]);
            e.target.value = ''; // pour pouvoir choisir de nouveau le même fichier
          }}
        />
        <button className="ghost" onClick={() => picker.current?.click()} aria-label="Joindre des fichiers" title="Joindre des fichiers (images, PDF, texte)">
          <Icon name="clip" size={18} />
        </button>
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
        {onVoice && (
          <button
            className="ghost"
            onClick={onVoice}
            disabled={busy || sending}
            aria-label="Conversation vocale"
            title="Conversation vocale : tu parles, Hive te répond à voix haute"
          >
            <Icon name="voice" size={18} />
          </button>
        )}
        <button className="primary" onClick={submit} disabled={disabled || !text.trim()} aria-label="Envoyer">
          <Icon name="send" size={18} />
        </button>
      </div>
      <p className="chat-composer-hint">Entrée pour envoyer, Maj + Entrée pour aller à la ligne. Glisse un fichier ici pour le joindre.</p>
    </div>
  );
}
