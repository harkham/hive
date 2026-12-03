// « À valider » : les actions que les agents ont demandées et qui attendent ta décision.
import { useState } from 'react';
import { api, type AgentSummary, type Approval, type Question } from '../api';
import { ago, dateTime, EmptyState, ErrorBox, Fold, Json, useData } from '../lib';
import { Markdown } from '../markdown';

/**
 * Le résultat d'une action en quelques mots : le JSON brut d'un outil (« [{"items":[{"id":… ») devient « 10 éléments »,
 * un objet ses premiers champs, un texte sa première ligne. Le détail complet reste dans l'infobulle et le journal.
 */
function readableResult(result: string | null): string {
  if (!result) return '—';
  const count = (n: number) => `${n} élément${n > 1 ? 's' : ''}`;
  try {
    const value = JSON.parse(result) as unknown;
    if (Array.isArray(value)) return count(value.length);
    if (value && typeof value === 'object') {
      const entries = Object.entries(value as Record<string, unknown>);
      const list = entries.find(([, v]) => Array.isArray(v));
      if (list) return count((list[1] as unknown[]).length);
      return entries
        .filter(([, v]) => v !== null && typeof v !== 'object')
        .slice(0, 3)
        .map(([k, v]) => `${k} : ${String(v)}`)
        .join(', ') || 'Fait';
    }
    return String(value);
  } catch {
    return result.split('\n')[0]!;
  }
}

export const STATUS_LABEL: Record<Approval['status'], [string, string]> = {
  en_attente: ['En attente', 'info'],
  acceptee: ['Acceptée', 'ok'],
  refusee: ['Refusée', 'muted'],
  echec: ['Échec', 'bad'],
};

/** Une question d'un agent : un toucher sur une réponse proposée, ou une réponse libre. L'agent reprend aussitôt. */
interface MailInput {
  a: string[];
  cc?: string[];
  cci?: string[];
  objet: string;
  texte: string;
  repondre_a?: string;
  pieces_jointes?: Array<{ fichier: string } | { nom: string; contenu: string }>;
}

/** Un mail à valider, tel qu'il partira : de quoi décider sans ouvrir les paramètres. */
function MailPreview({ input }: { input: MailInput }) {
  const files = (input.pieces_jointes ?? []).map((p) => ('fichier' in p ? p.fichier : `${p.nom} (écrit par l’agent)`));
  return (
    <div className="mail-preview">
      <dl>
        <dt>À</dt>
        <dd>{input.a.join(', ')}</dd>
        {input.cc?.length ? (
          <>
            <dt>Copie</dt>
            <dd>{input.cc.join(', ')}</dd>
          </>
        ) : null}
        {input.cci?.length ? (
          <>
            <dt>Copie cachée</dt>
            <dd>{input.cci.join(', ')}</dd>
          </>
        ) : null}
        {input.repondre_a && (
          <>
            <dt>Réponse à</dt>
            <dd>{input.repondre_a}</dd>
          </>
        )}
        <dt>Objet</dt>
        <dd>{input.objet}</dd>
        {files.length > 0 && (
          <>
            <dt>Pièces jointes</dt>
            <dd>{files.join(', ')}</dd>
          </>
        )}
      </dl>
      <pre className="mail-body">{input.texte}</pre>
    </div>
  );
}

/** Une question d'un agent, ou d'une étape « Demander » d'un scénario (aussi sur la page de l'exécution du scénario). */
export function QuestionCard({ question, agentName, onAnswered }: { question: Question; agentName: string; onAnswered: () => void }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  async function send(answer: string) {
    if (!answer.trim()) return;
    setBusy(true);
    setError(undefined);
    try {
      await api.answer(question.id, answer.trim());
      onAnswered();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  }

  return (
    <article className="approval question-card">
      <header className="approval-head">
        {question.scenario_run_id !== null ? (
          <span>
            Le scénario <strong>{question.scenario_name ?? ''}</strong> attend ta réponse
          </span>
        ) : (
          <span>
            <strong>{agentName}</strong> te pose une question
          </span>
        )}
        <span className="muted" title={dateTime(question.created_at)}>
          {ago(question.created_at)}
        </span>
        {question.scenario_run_id !== null ? (
          <a href={`#/scenario-runs/${question.scenario_run_id}`}>Voir le scénario et ce qu’il a fait</a>
        ) : (
          <a href={`#/runs/${question.run_id}`}>Voir l’exécution {question.run_id}</a>
        )}
      </header>
      {question.context && (
        <div className="step-result">
          <Markdown text={question.context} />
        </div>
      )}
      <p className="approval-summary">{question.question}</p>
      {question.choices.length > 0 && (
        <div className="row">
          {question.choices.map((choice) => (
            <button key={choice} disabled={busy} onClick={() => send(choice)}>
              {choice}
            </button>
          ))}
        </div>
      )}
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          void send(text);
        }}
      >
        <input
          className="question-input"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={question.choices.length > 0 ? 'Ou réponds librement…' : 'Ta réponse…'}
          aria-label="Ta réponse"
          maxLength={2000}
        />
        <button className="primary" type="submit" disabled={busy || !text.trim()}>
          Répondre
        </button>
      </form>
      <ErrorBox message={error} />
    </article>
  );
}

/**
 * Accepter, ou refuser en disant pourquoi : le motif, facultatif, s'ajoute à la note de retours de l'agent dans le carnet,
 * qu'il relit à chaque exécution. Claude Code ne relit pas le carnet : ses refus partent sans motif.
 */
function Decision({ agent, busy, onDecide }: { agent?: AgentSummary; busy: boolean; onDecide: (accept: boolean, motif?: string) => void }) {
  const [refusing, setRefusing] = useState(false);
  const [motif, setMotif] = useState('');

  if (refusing && agent) {
    return (
      <form
        className="refus"
        onSubmit={(e) => {
          e.preventDefault();
          onDecide(false, motif.trim() || undefined);
        }}
      >
        <p className="muted small">Pourquoi ? Facultatif : {agent.name} le retiendra pour la suite.</p>
        <input
          aria-label="Pourquoi tu refuses"
          autoFocus
          value={motif}
          onChange={(e) => setMotif(e.target.value)}
          placeholder="ex. Pas de CDD, seulement des CDI."
          maxLength={1000}
        />
        <div className="row">
          <button type="submit" disabled={busy}>
            Refuser
          </button>
          <button type="button" className="ghost" onClick={() => setRefusing(false)}>
            Annuler
          </button>
        </div>
      </form>
    );
  }
  return (
    <div className="row">
      <button className="primary" disabled={busy} onClick={() => onDecide(true)}>
        Accepter et exécuter
      </button>
      <button disabled={busy} onClick={() => (agent && agent.harness !== 'claude-code' ? setRefusing(true) : onDecide(false))}>
        Refuser
      </button>
    </div>
  );
}

/** Une action qui attend ta décision : ce qu'elle fera (résumé, aperçu d'un mail, paramètres exacts) et les boutons. */
export function ApprovalCard({
  approval: a,
  agentName,
  agent,
  busy,
  onDecide,
}: {
  approval: Approval;
  agentName: string;
  agent?: AgentSummary;
  busy: boolean;
  onDecide: (accept: boolean, motif?: string) => void;
}) {
  return (
    <article className="approval">
      <header className="approval-head">
        <span>
          <strong>{agentName}</strong> demande <code>{a.tool}</code>
        </span>
        <span className="muted" title={dateTime(a.created_at)}>
          {ago(a.created_at)}
        </span>
        {a.run_id && <a href={`#/runs/${a.run_id}`}>Voir l’exécution {a.run_id}</a>}
      </header>
      {a.summary ? (
        <>
          <p className="approval-summary">{a.summary}</p>
          {a.tool === 'mail_envoyer' && <MailPreview input={a.input as MailInput} />}
          <Fold summary="Paramètres exacts">
            <Json value={a.input} />
          </Fold>
        </>
      ) : (
        <Json value={a.input} />
      )}
      <Decision agent={agent} busy={busy} onDecide={onDecide} />
    </article>
  );
}

export function ApprovalsPage({ onChange }: { onChange: () => void }) {
  const { data: approvals, error, reload } = useData(() => api.approvals(), [], 5000);
  const { data: questions, reload: reloadQuestions } = useData(() => api.questions('en_attente'), [], 5000);
  const { data: agents } = useData(api.agents, []);
  const agentName = (id: string) => agents?.find((a) => a.id === id)?.name ?? id;
  const [busy, setBusy] = useState<number>();
  const [actionError, setActionError] = useState<string>();

  async function decide(id: number, accept: boolean, motif?: string) {
    setBusy(id);
    setActionError(undefined);
    try {
      await (accept ? api.accept(id) : api.reject(id, motif));
    } catch (e) {
      setActionError(e instanceof Error ? e.message : String(e));
    }
    setBusy(undefined);
    await reload();
    onChange();
  }

  const pending = approvals?.filter((a) => a.status === 'en_attente') ?? [];
  const done = approvals?.filter((a) => a.status !== 'en_attente') ?? [];

  return (
    <>
      <header className="page-head hex-field">
        <div>
          <h1>À valider</h1>
          <p className="lead">
            Les questions que les agents te posent en travaillant, et les actions qui ne partent jamais sans ton accord : elles attendent ici,
            et s’exécutent seulement si tu acceptes.
          </p>
        </div>
      </header>
      <ErrorBox message={error ?? actionError} />

      {questions?.map((q) => (
        <QuestionCard
          key={q.id}
          question={q}
          agentName={agentName(q.agent_id)}
          onAnswered={() => {
            void reloadQuestions();
            onChange();
          }}
        />
      ))}
      {approvals && pending.length === 0 && !questions?.length && (
        <EmptyState icon="approve" title="Rien n’attend ta décision">
          Les questions des agents et les actions qui demandent ton accord arrivent ici, avec une notification.
        </EmptyState>
      )}
      {pending.map((a) => (
        <ApprovalCard
          key={a.id}
          approval={a}
          agentName={agentName(a.agent_id)}
          agent={agents?.find((ag) => ag.id === a.agent_id)}
          busy={busy === a.id}
          onDecide={(accept, motif) => decide(a.id, accept, motif)}
        />
      ))}

      {done.length > 0 && (
        <>
          <h2 className="section-title">Décisions passées</h2>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th className="col-opt">N°</th>
                  <th className="col-opt">Agent</th>
                  <th>Action</th>
                  <th>Décision</th>
                  <th className="col-opt">Résultat</th>
                  <th>Quand</th>
                </tr>
              </thead>
              <tbody>
                {done.map((a) => (
                  <tr key={a.id}>
                    <td className="mono col-opt">{a.id}</td>
                    <td className="col-opt">{agentName(a.agent_id)}</td>
                    <td title={a.tool}>{a.summary ?? <code>{a.tool}</code>}</td>
                    <td>
                      <span className={`badge ${STATUS_LABEL[a.status][1]}`}>{STATUS_LABEL[a.status][0]}</span>
                    </td>
                    <td className="ellipsis col-opt" title={a.result ?? ''}>
                      {a.run_id ? <a href={`#/runs/${a.run_id}`}>{readableResult(a.result)}</a> : readableResult(a.result)}
                    </td>
                    <td title={dateTime(a.decided_at)}>{ago(a.decided_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </>
  );
}
