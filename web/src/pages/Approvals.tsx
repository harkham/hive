// « À valider » : les actions que les agents ont demandées et qui attendent ta décision.
import { useState } from 'react';
import { api, type Approval } from '../api';
import { ago, dateTime, ErrorBox, Fold, Json, useData } from '../lib';

const STATUS_LABEL: Record<Approval['status'], [string, string]> = {
  en_attente: ['En attente', 'info'],
  acceptee: ['Acceptée', 'ok'],
  refusee: ['Refusée', 'muted'],
  echec: ['Échec', 'bad'],
};

export function ApprovalsPage({ onChange }: { onChange: () => void }) {
  const { data: approvals, error, reload } = useData(() => api.approvals(), [], 5000);
  const [busy, setBusy] = useState<number>();
  const [actionError, setActionError] = useState<string>();

  async function decide(id: number, accept: boolean) {
    setBusy(id);
    setActionError(undefined);
    try {
      await (accept ? api.accept(id) : api.reject(id));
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
      <header className="page-head">
        <div>
          <h1>À valider</h1>
          <p className="muted">
            Les outils marqués <span className="badge info">validation</span> ne s’exécutent pas tout seuls : la demande attend ici.
          </p>
        </div>
      </header>
      <ErrorBox message={error ?? actionError} />

      {pending.length === 0 && <p className="muted">Rien en attente.</p>}
      {pending.map((a) => (
        <div key={a.id} className="panel approval">
          <div className="row between">
            <div>
              <strong>{a.agent_id}</strong> veut utiliser <code>{a.tool}</code>
              <span className="muted"> · {ago(a.created_at)}</span>
            </div>
            {a.run_id && <a href={`#/runs/${a.run_id}`}>Exécution n°{a.run_id}</a>}
          </div>
          {a.summary ? (
            <>
              <p className="approval-summary">{a.summary}</p>
              <Fold summary="Paramètres exacts">
                <Json value={a.input} />
              </Fold>
            </>
          ) : (
            <Json value={a.input} />
          )}
          <div className="row">
            <button className="primary" disabled={busy === a.id} onClick={() => decide(a.id, true)}>
              Accepter et exécuter
            </button>
            <button disabled={busy === a.id} onClick={() => decide(a.id, false)}>
              Refuser
            </button>
          </div>
        </div>
      ))}

      {done.length > 0 && (
        <>
          <h2 className="section-title">Déjà traitées</h2>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>N°</th>
                  <th>Agent</th>
                  <th>Action</th>
                  <th>Décision</th>
                  <th>Résultat</th>
                  <th>Quand</th>
                </tr>
              </thead>
              <tbody>
                {done.map((a) => (
                  <tr key={a.id}>
                    <td className="mono">{a.id}</td>
                    <td>{a.agent_id}</td>
                    <td title={a.tool}>{a.summary ?? <code>{a.tool}</code>}</td>
                    <td>
                      <span className={`badge ${STATUS_LABEL[a.status][1]}`}>{STATUS_LABEL[a.status][0]}</span>
                    </td>
                    <td className="ellipsis" title={a.result ?? ''}>
                      {a.result ?? '—'}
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
