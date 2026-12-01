// Inspecteur d'une exécution : tout ce qui s'est passé, dans l'ordre, avec les requêtes exactes envoyées à Claude.
import { useEffect, useRef, useState } from 'react';
import { api, type Run, type RunEvent } from '../api';
import { dateTime, duration, ErrorBox, Fold, go, Json, StatusBadge, tokens, usd } from '../lib';

export function RunPage({ id }: { id: number }) {
  const [run, setRun] = useState<Run>();
  const [events, setEvents] = useState<RunEvent[]>([]);
  const [error, setError] = useState<string>();
  const lastId = useRef(0);

  useEffect(() => {
    lastId.current = 0;
    setEvents([]);
    setRun(undefined);
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    // Charge les nouveaux événements toutes les secondes tant que l'exécution tourne
    // (et encore un peu après : une validation acceptée plus tard s'ajoute au journal).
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

  const relaunch = async (dryRun: boolean) => {
    const { runId } = await api.startRun(run.agent_id, run.task, dryRun);
    go(`/runs/${runId}`);
  };

  return (
    <>
      <header className="page-head">
        <div>
          <a className="crumb" href={`#/agents/${run.agent_id}`}>
            ← {run.agent_id}
          </a>
          <h1>
            Exécution n°{run.id} <StatusBadge status={run.status} />
            {run.dry_run ? <span className="badge muted">simulation</span> : null}
          </h1>
          <p className="task">{run.task}</p>
        </div>
        <div className="row">
          {run.status === 'en_cours' ? (
            <button className="danger" onClick={() => api.cancelRun(run.id)}>
              Arrêter
            </button>
          ) : (
            <>
              <button onClick={() => relaunch(true)}>Rejouer en simulation</button>
              <button className="primary" onClick={() => relaunch(false)}>
                Relancer
              </button>
            </>
          )}
        </div>
      </header>

      <dl className="facts wide">
        <div>
          <dt>Début</dt>
          <dd>{dateTime(run.started_at)}</dd>
        </div>
        <div>
          <dt>Durée</dt>
          <dd>{duration(run.started_at, run.ended_at)}</dd>
        </div>
        <div>
          <dt>Déclencheur</dt>
          <dd>{run.trigger}</dd>
        </div>
        <div>
          <dt>Tokens entrée / sortie</dt>
          <dd>
            {tokens(run.input_tokens + run.cache_read_tokens + run.cache_write_tokens)} / {tokens(run.output_tokens)}
          </dd>
        </div>
        <div>
          <dt>Coût estimé</dt>
          <dd>{usd(run.cost_usd)}</dd>
        </div>
      </dl>

      {run.result && (
        <section className="panel result">
          <h2>Résultat</h2>
          <div className="prose">{run.result}</div>
        </section>
      )}
      {run.error && <div className="error-box">{run.error}</div>}

      <h2 className="section-title">Journal</h2>
      <ol className="timeline">
        {events.map((event) => (
          <EventItem key={event.id} event={event} />
        ))}
        {run.status === 'en_cours' && <li className="event pending">…</li>}
      </ol>
    </>
  );
}

const TYPE_LABEL: Record<string, string> = {
  debut: 'Début',
  log: 'Log',
  requete_claude: 'Requête',
  reponse_claude: 'Claude',
  appel_outil: 'Outil',
  resultat_outil: 'Résultat',
  validation: 'Validation',
  erreur: 'Erreur',
  fin: 'Fin',
};

function EventItem({ event }: { event: RunEvent }) {
  const data = (event.data ?? {}) as Record<string, any>;
  return (
    <li className={`event ${event.type}`}>
      <div className="event-head">
        <span className="event-type">{TYPE_LABEL[event.type] ?? event.type}</span>
        <span className="event-title">{event.title}</span>
        <time>{new Date(event.at).toLocaleTimeString('fr-FR')}</time>
      </div>
      <div className="event-body">
        <EventBody type={event.type} data={data} />
      </div>
    </li>
  );
}

function EventBody({ type, data }: { type: string; data: Record<string, any> }) {
  switch (type) {
    case 'debut':
      return (
        <p className="muted">
          {data.settings?.model} · effort {data.settings?.effort}
          {data.dryRun ? ' · simulation' : ''}
        </p>
      );
    case 'requete_claude':
      return <RequestView params={data} />;
    case 'reponse_claude':
      return (
        <>
          <Blocks blocks={data.content ?? []} />
          <p className="meta">
            {data.model} · arrêt : <code>{data.stop_reason}</code> · {tokens(data.usage?.input_tokens ?? 0)} en entrée
            {data.usage?.cache_read_input_tokens ? ` (+${tokens(data.usage.cache_read_input_tokens)} en cache)` : ''},{' '}
            {tokens(data.usage?.output_tokens ?? 0)} en sortie · {data.duration_ms} ms
            {data.request_id ? ` · ${data.request_id}` : ''}
          </p>
          {data.stop_details && <Json value={data.stop_details} />}
          <Fold summary="Réponse brute (JSON)">
            <Json value={data} />
          </Fold>
        </>
      );
    case 'appel_outil':
      return <Json value={data.input} />;
    case 'resultat_outil':
      return <pre className={`plain ${data.isError ? 'bad-text' : ''}`}>{data.result}</pre>;
    case 'validation':
      return data.approvalId ? (
        <p>
          <a href="#/validations">Voir dans « À valider »</a>
        </p>
      ) : data.result || data.error ? (
        <pre className="plain">{data.result ?? data.error}</pre>
      ) : null;
    case 'erreur':
      return data.stack ? (
        <Fold summary="Pile d’appels">
          <pre className="plain">{data.stack}</pre>
        </Fold>
      ) : null;
    case 'fin':
      return null;
    default:
      return Object.keys(data).length ? <Json value={data} /> : null;
  }
}

/** La requête envoyée à Claude, découpée pour être lisible (et le JSON brut à côté). */
function RequestView({ params }: { params: Record<string, any> }) {
  const messages: any[] = params.messages ?? [];
  const last = messages.at(-1);
  return (
    <>
      <p className="meta">
        {messages.length} message{messages.length > 1 ? 's' : ''} · {(params.tools ?? []).length} outil(s) · max_tokens {params.max_tokens}
        {params.output_config?.effort ? ` · effort ${params.output_config.effort}` : ''}
      </p>
      <Fold summary="Prompt système">
        <pre className="plain">{typeof params.system === 'string' ? params.system : JSON.stringify(params.system, null, 2)}</pre>
      </Fold>
      <Fold summary={`Historique complet (${messages.length} messages)`}>
        {messages.map((m, i) => (
          <div key={i} className="message">
            <span className="role">{m.role}</span>
            {typeof m.content === 'string' ? <pre className="plain">{m.content}</pre> : <Blocks blocks={m.content} />}
          </div>
        ))}
      </Fold>
      {last && messages.length === 1 && typeof last.content === 'string' && <pre className="plain">{last.content}</pre>}
      <Fold summary="Requête brute (JSON)">
        <Json value={params} />
      </Fold>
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
              </div>
            );
          case 'thinking':
            return block.thinking ? (
              <div key={i} className="block thinking">
                <span className="block-label">réflexion (résumé)</span>
                {block.thinking}
              </div>
            ) : null;
          case 'tool_use':
            return (
              <div key={i} className="block tool-use">
                <span className="block-label">→ {block.name}</span>
                <code>{JSON.stringify(block.input)}</code>
              </div>
            );
          case 'tool_result':
            return (
              <div key={i} className={`block tool-result ${block.is_error ? 'bad-text' : ''}`}>
                <span className="block-label">← résultat</span>
                <pre className="plain">{typeof block.content === 'string' ? block.content : JSON.stringify(block.content, null, 2)}</pre>
              </div>
            );
          case 'fallback':
            return (
              <div key={i} className="block warn-text">
                Modèle de secours : {block.from?.model} → {block.to?.model}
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
