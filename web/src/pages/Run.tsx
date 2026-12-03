// Inspecteur d'une exécution : son avancement (ce que l'agent dit et décide), ou tout ce qui s'est passé, tour par tour,
// avec les requêtes exactes envoyées à Claude. Le plus récent en haut.
import { useEffect, useRef, useState } from 'react';
import { api, type Run, type RunEvent } from '../api';
import { elementsAvancement, paroleDe, resumeDetails } from '../avancement';
import { Markdown } from '../markdown';
import { dateTime, duration, ErrorBox, fileSize, Fold, go, Icon, Json, StatusBadge, tokens, usd, useData } from '../lib';

type Mode = 'avancement' | 'detail';
const MODES: Array<[Mode, string]> = [
  ['avancement', 'Avancement'],
  ['detail', 'Tout le détail'],
];
// Le mode choisi vaut pour toutes les exécutions, jusqu'au prochain choix.
const MODE_KEY = 'hive-journal';

export function RunPage({ id }: { id: number }) {
  const [run, setRun] = useState<Run>();
  // Dans l'ordre du journal : la suite du sondage (lastId) et la dernière activité lisent le dernier événement.
  const [events, setEvents] = useState<RunEvent[]>([]);
  const [error, setError] = useState<string>();
  const [mode, setMode] = useState<Mode>(() => (localStorage.getItem(MODE_KEY) === 'detail' ? 'detail' : 'avancement'));
  const lastId = useRef(0);
  const { data: agents } = useData(api.agents, []);

  useEffect(() => {
    lastId.current = 0;
    setEvents([]);
    setRun(undefined);
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    // Nouveaux événements chaque seconde tant que l'exécution tourne, puis toutes les 10 s
    // (une demande acceptée plus tard s'ajoute encore au journal).
    const poll = async () => {
      try {
        const data = await api.run(id, lastId.current);
        if (stopped) return;
        setRun(data.run);
        if (data.events.length) {
          lastId.current = data.events.at(-1)!.id;
          setEvents((prev) => [...prev, ...data.events]);
        }
        timer = setTimeout(poll, data.run.status === 'en_cours' ? 1000 : 10000);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    };
    void poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [id]);

  if (error && !run) return <ErrorBox message={error} />;
  if (!run) return <p className="muted">Chargement…</p>;
  const agent = agents?.find((a) => a.id === run.agent_id);
  // Ton retour va dans le carnet, que les harnais modèle et chat mettent dans leur prompt. Claude Code ne l'y met pas :
  // il ne le relirait pas. Un agent supprimé depuis n'en reçoit plus non plus.
  const retourPossible = run.status !== 'en_cours' && agent !== undefined && agent.harness !== 'claude-code';

  const choisirMode = (choix: Mode) => {
    setMode(choix);
    localStorage.setItem(MODE_KEY, choix);
  };

  const relaunch = async (dryRun: boolean) => {
    const { runId } = await api.startRun(run.agent_id, run.task, dryRun);
    go(`/runs/${runId}`);
  };

  return (
    <>
      <header className="page-head hex-field">
        <div>
          <a className="crumb" href={`#/agents/${run.agent_id}`}>
            <Icon name="back" size={16} />
            {agent?.name ?? run.agent_id}
          </a>
          <h1>
            Exécution {run.id}
            <StatusBadge status={run.status} />
            {run.dry_run ? <span className="badge muted">Simulation</span> : null}
          </h1>
          <p className="lead task">{run.task}</p>
          {(run.parent_run_id || run.conversation_id || run.scenario_run_id) && (
            <p className="run-origin">
              {run.parent_run_id ? (
                <a href={`#/runs/${run.parent_run_id}`}>Tâche confiée par l’exécution {run.parent_run_id}</a>
              ) : run.scenario_run_id ? (
                <a href={`#/scenario-runs/${run.scenario_run_id}`}>Étape d’un scénario : voir toutes ses étapes</a>
              ) : (
                <a href={`#/chat/${run.conversation_id}`}>Message de la conversation</a>
              )}
            </p>
          )}
          {run.status === 'en_cours' && <DerniereActivite events={events} />}
        </div>
        <div className="head-actions">
          {run.status === 'en_cours' ? (
            <button className="danger" onClick={() => api.cancelRun(run.id)}>
              <Icon name="stop" size={16} />
              Arrêter
            </button>
          ) : (
            <>
              {/* Un rapport terminé : en discuter avec Hive, qui l'aura sous les yeux. (Un message du chat a déjà sa conversation.) */}
              {run.status === 'termine' && run.result && !run.conversation_id && (
                <a className="button" href={`#/chat/rapport/${run.id}`}>
                  <Icon name="chat" size={16} />
                  Discuter
                </a>
              )}
              {/* Courrier se relance par son formulaire : ses fichiers, ses destinataires fixés et la validation choisie
                  ne sont pas gardés avec l'exécution. */}
              {run.agent_id === 'courrier' ? (
                <a className="button primary" href="#/agents/courrier">
                  <Icon name="send" size={16} />
                  Nouveau mail
                </a>
              ) : (
                <>
                  <button onClick={() => relaunch(true)}>Rejouer en simulation</button>
                  <button className="primary" onClick={() => relaunch(false)}>
                    <Icon name="play" size={16} />
                    Relancer
                  </button>
                </>
              )}
            </>
          )}
        </div>
      </header>

      <dl className="facts">
        <div>
          <dt>Début</dt>
          <dd>{dateTime(run.started_at)}</dd>
        </div>
        <div>
          <dt>Durée</dt>
          <dd>{duration(run.started_at, run.ended_at)}</dd>
        </div>
        <div>
          <dt>Lancée</dt>
          <dd>{TRIGGER[run.trigger] ?? run.trigger}</dd>
        </div>
        <div>
          <dt>Tokens lus</dt>
          <dd>{tokens(run.input_tokens + run.cache_read_tokens + run.cache_write_tokens)}</dd>
        </div>
        <div>
          <dt>Tokens écrits</dt>
          <dd>{tokens(run.output_tokens)}</dd>
        </div>
        <div>
          <dt>Coût estimé</dt>
          <dd>{usd(run.cost_usd)}</dd>
        </div>
      </dl>

      {/* Une tâche déclarée non faite a les deux : la raison d'abord, puis le compte rendu de l'agent. */}
      {run.error && <div className="error-box">{run.error}</div>}
      {run.result && (
        <section className="outcome">
          <h2>{run.error ? 'Son compte rendu' : 'Réponse finale'}</h2>
          <Markdown text={run.result} />
        </section>
      )}
      <RunFiles runId={run.id} status={run.status} />
      {retourPossible && <Retour key={run.id} runId={run.id} agentName={agent.name} />}

      <div className="journal-head">
        <h2 className="section-title">Journal</h2>
        <div className="tabs" role="tablist" aria-label="Affichage du journal">
          {MODES.map(([key, label]) => (
            <button key={key} role="tab" aria-selected={mode === key} className={mode === key ? 'active' : ''} onClick={() => choisirMode(key)}>
              {label}
            </button>
          ))}
        </div>
      </div>
      {mode === 'avancement' ? <Avancement events={events} running={run.status === 'en_cours'} /> : <Timeline events={events} running={run.status === 'en_cours'} />}
    </>
  );
}

/** Les fichiers de l'exécution : téléchargeables tant qu'ils ne sont pas effacés (à la fin de l'exécution ou du scénario). */
/**
 * Ton retour sur l'exécution : ajouté à la note de retours de l'agent dans le carnet (épinglée, lue par lui seul), qu'il
 * relit à chaque exécution. La saisie reste ici, à l'abri du rafraîchissement de l'exécution toutes les 10 secondes.
 */
function Retour({ runId, agentName }: { runId: number; agentName: string }) {
  const [avis, setAvis] = useState<'bien' | 'a_corriger'>();
  const [texte, setTexte] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [ajoute, setAjoute] = useState<string>();

  async function envoyer() {
    if (!avis) return;
    setBusy(true);
    setError(undefined);
    try {
      setAjoute((await api.addRetour(runId, avis, texte)).title);
      setAvis(undefined);
      setTexte('');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    setBusy(false);
  }

  return (
    <section className="retour">
      <h2 className="section-title">Ton retour</h2>
      <p className="muted small">
        Ce que {agentName} doit retenir pour la suite. Ton retour s’ajoute à sa note de retours dans le carnet, épinglée : il la relit à chaque
        exécution, et tu peux la réécrire.
      </p>
      <div className="visibility" role="radiogroup" aria-label="Ton avis">
        <label className="check">
          <input type="radio" name="retour-avis" checked={avis === 'bien'} onChange={() => setAvis('bien')} />
          <span>Bien</span>
        </label>
        <label className="check">
          <input type="radio" name="retour-avis" checked={avis === 'a_corriger'} onChange={() => setAvis('a_corriger')} />
          <span>À corriger</span>
        </label>
      </div>
      <textarea
        rows={3}
        maxLength={1000}
        value={texte}
        onChange={(e) => setTexte(e.target.value)}
        aria-label="Ce qu’il doit retenir"
        placeholder={avis === 'bien' ? 'ex. Ce format est parfait, garde-le.' : 'ex. Trop long : trois lignes au plus. Pas d’offres en CDD.'}
      />
      <ErrorBox message={error} />
      <div className="row">
        <button className="primary" disabled={busy || !avis || !texte.trim()} onClick={envoyer}>
          Ajouter au carnet
        </button>
        {ajoute && (
          <span className="muted small">
            Ajouté à la note <a href="#/carnet">« {ajoute} »</a>.
          </span>
        )}
      </div>
    </section>
  );
}

function RunFiles({ runId, status }: { runId: number; status: string }) {
  const { data: files } = useData(() => api.runFiles(runId), [runId, status]);
  if (!files || files.length === 0) return null;
  return (
    <section className="run-files">
      <h2 className="section-title">Fichiers</h2>
      <ul>
        {files.map((f) => (
          <li key={f.id}>
            <Icon name="clip" size={14} />
            {f.purged_at ? <span className="run-file-name">{f.name}</span> : <a href={`/api/run-files/${f.id}`}>{f.name}</a>}
            <span className="muted small">
              {fileSize(f.size)}, {f.received ? 'reçu d’une étape d’avant' : f.origin === 'depose' ? 'déposé au lancement' : 'écrit par l’agent'}
              {f.purged_at && ', effacé à la fin de l’exécution'}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

const TRIGGER: Record<string, string> = {
  manuel: 'Depuis l’interface',
  planifie: 'Par la planification',
  nouveaute: 'Parce qu’il y avait du nouveau',
  scenario: 'Étape d’un scénario',
  webhook: 'De l’extérieur, avec sa clé d’API',
  cli: 'En ligne de commande',
  test: 'Test',
  chat: 'Depuis le chat',
  agent: 'Par un autre agent',
};

/** Découpe le journal en tours : un tour commence à chaque requête envoyée à Claude. */
function groupByTurn(events: RunEvent[]): Array<{ turn: number | null; events: RunEvent[] }> {
  const groups: Array<{ turn: number | null; events: RunEvent[] }> = [];
  let turn = 0;
  for (const event of events) {
    if (event.type === 'requete_claude') groups.push({ turn: ++turn, events: [] });
    else if (groups.length === 0 || ((event.type === 'fin' || event.type === 'erreur') && groups.at(-1)!.turn !== null)) {
      groups.push({ turn: null, events: [] });
    }
    groups.at(-1)!.events.push(event);
  }
  return groups;
}

function Attente() {
  return (
    <p className="waiting">
      <span className="hex-glyph running" aria-hidden />
      L’agent travaille…
    </p>
  );
}

// Les deux modes groupent dans l'ordre du journal, puis inversent à l'affichage. Un groupe a pour clé son premier
// événement, qui ne change pas quand le groupe grandit : un repli ouvert reste ouvert, et sur le sien.

/** Tout le détail, tour par tour, le plus récent en haut. */
function Timeline({ events, running }: { events: RunEvent[]; running: boolean }) {
  return (
    <div className="timeline">
      {running && <Attente />}
      {groupByTurn(events)
        .reverse()
        .map((group) => (
          <section key={group.events[0]!.id} className={group.turn ? 'turn' : 'turn plain'}>
            {group.turn && <TurnHeader turn={group.turn} events={group.events} />}
            <ol>
              {[...group.events].reverse().map((event) => (
                <EventItem key={event.id} event={event} />
              ))}
            </ol>
          </section>
        ))}
    </div>
  );
}

/** Ce que l'agent dit et décide, le plus récent en haut ; chaque suite d'étapes de détail tient sur une ligne repliée. */
function Avancement({ events, running }: { events: RunEvent[]; running: boolean }) {
  const elements = elementsAvancement(events).reverse();
  return (
    <div className="timeline">
      {running && <Attente />}
      {elements.length > 0 && (
        <section className="turn avancement">
          <ol>
            {elements.map((element) =>
              element.type === 'details' ? (
                <li key={`details-${element.events[0]!.id}`} className="event details">
                  <Fold summary={resumeDetails(element.events)}>
                    <ol>
                      {[...element.events].reverse().map((event) => (
                        <EventItem key={event.id} event={event} />
                      ))}
                    </ol>
                  </Fold>
                </li>
              ) : (
                <ElementAvancement key={element.event.id} event={element.event} />
              ),
            )}
          </ol>
        </section>
      )}
    </div>
  );
}

/** Une phrase de l'agent en entier ; une note du harnais sur une ligne, son détail replié ; le reste comme dans le détail. */
function ElementAvancement({ event }: { event: RunEvent }) {
  const parole = paroleDe(event);
  const heure = <time dateTime={event.at}>{new Date(event.at).toLocaleTimeString('fr-FR')}</time>;
  if (parole) {
    return (
      <li className="event parole">
        <div className="event-head">
          <span className="event-type">{event.type === 'log' ? 'Claude Code' : 'Claude'}</span>
          {heure}
        </div>
        <div className="event-body">
          <div className="block text">{parole}</div>
        </div>
      </li>
    );
  }
  if (event.type === 'log') {
    return (
      <li className="event log">
        <div className="event-head">
          <span className="event-title">{event.title}</span>
          {heure}
        </div>
        {event.data != null && (
          <div className="event-body">
            <Fold summary="Détail">
              <Json value={event.data} />
            </Fold>
          </div>
        )}
      </li>
    );
  }
  return <EventItem event={event} />;
}

// Tout ce que Claude a lu : la partie hors cache, plus ce qui a été écrit dans le cache ou relu depuis le cache.
const inputTokens = (usage?: Record<string, number | null>) =>
  (usage?.input_tokens ?? 0) + (usage?.cache_creation_input_tokens ?? 0) + (usage?.cache_read_input_tokens ?? 0);

function TurnHeader({ turn, events }: { turn: number; events: RunEvent[] }) {
  const response = events.find((e) => e.type === 'reponse_claude')?.data as Record<string, any> | undefined;
  const tools = events.filter((e) => e.type === 'appel_outil').length;
  return (
    <header className="turn-head">
      <h3>Tour {turn}</h3>
      {response && (
        <span className="turn-meta">
          <span>{(response.duration_ms / 1000).toFixed(1)} s</span>
          <span>{tokens(inputTokens(response.usage))} lus</span>
          {response.usage?.cache_read_input_tokens ? <span>dont {tokens(response.usage.cache_read_input_tokens)} depuis le cache</span> : null}
          <span>{tokens(response.usage?.output_tokens ?? 0)} écrits</span>
          {tools > 0 && <span>{tools} outil{tools > 1 ? 's' : ''}</span>}
        </span>
      )}
    </header>
  );
}

const TYPE_LABEL: Record<string, string> = {
  debut: 'Début',
  log: 'Note du harnais',
  requete_claude: 'Envoyé à Claude',
  reponse_claude: 'Claude répond',
  appel_outil: 'Appel d’outil',
  resultat_outil: 'Résultat',
  validation: 'Validation',
  sous_execution: 'Tâche confiée',
  question: 'Question',
  erreur: 'Erreur',
  fin: 'Terminé',
};

function EventItem({ event }: { event: RunEvent }) {
  const data = (event.data ?? {}) as Record<string, any>;
  const isToolError = event.type === 'resultat_outil' && data.isError;
  return (
    <li className={`event ${event.type}${isToolError ? ' failed' : ''}`}>
      <div className="event-head">
        <span className="event-type">{TYPE_LABEL[event.type] ?? event.type}</span>
        <span className="event-title">{titleOf(event, data)}</span>
        <time dateTime={event.at}>{new Date(event.at).toLocaleTimeString('fr-FR')}</time>
      </div>
      <div className="event-body">
        <EventBody type={event.type} data={data} />
      </div>
    </li>
  );
}

function titleOf(event: RunEvent, data: Record<string, any>): string {
  switch (event.type) {
    case 'requete_claude':
      return data.model ?? '';
    case 'reponse_claude':
      return STOP[data.stop_reason] ?? data.stop_reason ?? '';
    case 'debut':
      return data.task ? '' : event.title;
    case 'fin':
      return '';
    default:
      return event.title;
  }
}

const STOP: Record<string, string> = {
  tool_use: 'veut utiliser des outils',
  end_turn: 'a fini',
  max_tokens: 'coupé : limite de longueur atteinte',
  refusal: 'refuse la demande',
  pause_turn: 'fait une pause',
};

function EventBody({ type, data }: { type: string; data: Record<string, any> }) {
  switch (type) {
    case 'debut':
      return (
        <p className="meta">
          <span>{data.settings?.model}</span>
          <span>effort {data.settings?.effort}</span>
          {data.dryRun && <span>simulation</span>}
        </p>
      );
    case 'requete_claude':
      return <RequestView params={data} />;
    case 'reponse_claude':
      return (
        <>
          <Blocks blocks={data.content ?? []} />
          {data.stop_details && <Json value={data.stop_details} />}
          <Fold summary="Réponse brute (JSON)">
            <p className="meta">
              <span>{data.model}</span>
              <span>arrêt : {data.stop_reason}</span>
              {data.usage?.cache_read_input_tokens ? <span>{tokens(data.usage.cache_read_input_tokens)} lus depuis le cache</span> : null}
              {data.request_id && <span className="mono">{data.request_id}</span>}
            </p>
            <Json value={data} />
          </Fold>
        </>
      );
    case 'appel_outil':
      // Les paramètres sont déjà visibles dans la réponse de Claude juste au-dessus.
      return (
        <Fold summary="Paramètres reçus par l’outil">
          <Json value={data.input} />
        </Fold>
      );
    case 'resultat_outil':
      return <pre className="plain">{data.result}</pre>;
    case 'validation':
      return data.approvalId ? (
        <p>
          <a href="#/validations">Décider dans « À valider »</a>
        </p>
      ) : data.result || data.error ? (
        <pre className="plain">{data.result ?? data.error}</pre>
      ) : null;
    case 'question':
      // La question posée (data.choices), puis sa réponse (data.answer), ou rien à temps.
      return data.answer ? (
        <pre className="plain">{data.answer}</pre>
      ) : data.choices ? (
        <p>
          {data.choices.length > 0 && <>Réponses proposées : {data.choices.join(', ')}. </>}
          <a href="#/validations">Répondre dans « À valider »</a>
        </p>
      ) : null;
    case 'sous_execution':
      return (
        <p>
          <a href={`#/runs/${data.runId}`}>Voir son exécution et son journal</a>
        </p>
      );
    case 'erreur':
      return data.stack ? (
        <Fold summary="Pile d’appels">
          <pre className="plain">{data.stack}</pre>
        </Fold>
      ) : null;
    default:
      return Object.keys(data).length && type !== 'fin' ? <Json value={data} /> : null;
  }
}

/** La requête envoyée à Claude, découpée pour être lisible, et le JSON brut à côté. */
function RequestView({ params }: { params: Record<string, any> }) {
  const messages: any[] = params.messages ?? [];
  const first = messages.length === 1 && typeof messages[0]?.content === 'string' ? messages[0].content : null;
  return (
    <>
      <p className="meta">
        <span>
          {messages.length} message{messages.length > 1 ? 's' : ''}
        </span>
        <span>{(params.tools ?? []).length} outils</span>
        <span>max_tokens {params.max_tokens}</span>
        {params.output_config?.effort && <span>effort {params.output_config.effort}</span>}
        {params.cache_control && <span>cache automatique</span>}
      </p>
      {first && <div className="block user-message">{first}</div>}
      <div className="folds">
        <Fold summary="Prompt système">
          {typeof params.system === 'string' ? (
            <pre className="plain">{params.system}</pre>
          ) : (
            (params.system ?? []).map((block: Record<string, any>, i: number) => (
              <div key={i}>
                <pre className="plain">{block.type === 'text' ? block.text : JSON.stringify(block, null, 2)}</pre>
                {block.cache_control && <p className="meta">Point de cache : tout ce qui précède (outils et prompt système) est mis en cache.</p>}
              </div>
            ))
          )}
        </Fold>
        <Fold summary={`Historique complet (${messages.length})`}>
          {messages.map((m, i) => (
            <div key={i} className="message">
              <span className="role">{m.role === 'user' ? 'Utilisateur ou outils' : 'Claude'}</span>
              {typeof m.content === 'string' ? <pre className="plain">{m.content}</pre> : <Blocks blocks={m.content} />}
            </div>
          ))}
        </Fold>
        <Fold summary="Requête brute (JSON)">
          <Json value={params} />
        </Fold>
      </div>
    </>
  );
}

function Blocks({ blocks }: { blocks: any[] }) {
  return (
    <div className="blocks">
      {blocks.map((block, i) => {
        switch (block.type) {
          case 'text':
            return (
              <div key={i} className="block text">
                {block.text}
                {block.citations?.length ? (
                  <span className="citations">
                    {[...new Set<string>(block.citations.map((c: any) => c.url).filter(Boolean))].map((url) => (
                      <SafeLink key={url} url={url} />
                    ))}
                  </span>
                ) : null}
              </div>
            );
          case 'thinking':
            return block.thinking ? (
              <div key={i} className="block thinking">
                <span className="block-label">Réflexion, en résumé</span>
                {block.thinking}
              </div>
            ) : null;
          case 'tool_use':
            return (
              <div key={i} className="block tool-use">
                <code className="tool-call">{block.name}</code>
                <code className="tool-args">{JSON.stringify(block.input)}</code>
              </div>
            );
          case 'tool_result':
            return (
              <div key={i} className={`block tool-result${block.is_error ? ' failed' : ''}`}>
                <span className="block-label">Résultat{block.is_error ? ' en erreur' : ''}</span>
                <pre className="plain">{typeof block.content === 'string' ? block.content : JSON.stringify(block.content, null, 2)}</pre>
              </div>
            );
          case 'server_tool_use':
            // Outil exécuté par l'API elle-même (recherche web, lecture de page).
            return (
              <div key={i} className="block tool-use server">
                <Icon name="web" size={15} />
                <span>
                  {block.name === 'web_search'
                    ? `Recherche web : « ${block.input?.query ?? ''} »`
                    : block.name === 'web_fetch'
                      ? `Lecture : ${block.input?.url ?? ''}`
                      : block.name}
                </span>
              </div>
            );
          case 'web_search_tool_result':
          case 'web_fetch_tool_result':
            return <WebResult key={i} block={block} />;
          case 'fallback':
            return (
              <div key={i} className="block warn-text">
                Modèle de secours : {block.from?.model} a refusé, {block.to?.model} a continué.
              </div>
            );
          default:
            return (
              <div key={i} className="block">
                <span className="block-label">{block.type}</span>
              </div>
            );
        }
      })}
    </div>
  );
}

/** Lien vers une adresse venue du web : seulement http(s), ouvert à part. */
function SafeLink({ url, label }: { url: string; label?: string }) {
  if (!/^https?:\/\//i.test(url)) return <span>{label ?? url}</span>;
  return (
    <a href={url} target="_blank" rel="noopener noreferrer">
      {label ?? new URL(url).host}
    </a>
  );
}

/** Résultat d'une recherche web (liste de pages) ou d'une lecture de page, renvoyé par l'API. */
function WebResult({ block }: { block: any }) {
  const content = block.content;
  if (!content || content.type?.endsWith('_error')) {
    return <div className="block tool-result failed">Échec : {content?.error_code ?? 'inconnu'}</div>;
  }
  if (Array.isArray(content)) {
    return (
      <div className="block tool-result">
        <span className="block-label">{content.length} résultat{content.length > 1 ? 's' : ''}</span>
        <ul className="web-results">
          {content.map((r: any, n: number) => (
            <li key={n}>
              <SafeLink url={r.url} label={r.title || r.url} />
              {r.page_age && <span className="muted"> ({r.page_age})</span>}
            </li>
          ))}
        </ul>
      </div>
    );
  }
  return (
    <div className="block tool-result">
      <span className="block-label">Page lue</span>
      <SafeLink url={content.url ?? ''} label={content.content?.title || content.url} />
    </div>
  );
}

/**
 * Pendant qu'elle tourne : depuis quand rien n'a bougé dans le journal, et la dernière chose faite. Une commande longue
 * (des tests, un build) ne laisse rien au journal avant sa fin : sans ça, on croirait l'exécution figée.
 */
function DerniereActivite({ events }: { events: Array<{ at: string; title: string }> }) {
  const derniere = events.at(-1);
  if (!derniere) return null;
  const minutes = Math.floor((Date.now() - new Date(derniere.at).getTime()) / 60_000);
  const titre = derniere.title.split('\n')[0]!;
  return (
    <p className={`run-activite${minutes >= 5 ? ' calme' : ''}`}>
      {minutes < 1 ? 'Au travail' : `Rien de nouveau depuis ${minutes} min`}, dernière étape : <span>{titre.length > 120 ? `${titre.slice(0, 120)}…` : titre}</span>
      {minutes >= 5 && ' (une commande longue, ou qui attend une saisie que personne ne peut faire).'}
    </p>
  );
}
