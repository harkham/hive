// Accueil : la liste des agents, leur état et leur prochaine exécution.
import { api, type Overview } from '../api';
import { ago, ErrorBox, StatusBadge, useData } from '../lib';

export function AgentsPage({ overview }: { overview?: Overview }) {
  const { data: agents, error } = useData(api.agents, [], 4000);

  return (
    <>
      <header className="page-head">
        <div>
          <h1>Agents</h1>
          <p className="muted">
            Chaque agent est un dossier <code>agents/&lt;id&gt;/</code> : son harnais (<code>agent.ts</code>) et son rôle (
            <code>instructions.md</code>).
          </p>
        </div>
      </header>
      <ErrorBox message={error} />
      {overview?.pendingApprovals ? (
        <a className="banner" href="#/validations">
          {overview.pendingApprovals} action{overview.pendingApprovals > 1 ? 's attendent' : ' attend'} ta validation →
        </a>
      ) : null}

      <div className="cards">
        {agents?.map((agent) => (
          <a key={agent.id} className="card agent-card" href={`#/agents/${agent.id}`}>
            <div className="card-top">
              <h2>{agent.name}</h2>
              {agent.error ? (
                <span className="badge bad">Ne se charge pas</span>
              ) : agent.running ? (
                <span className="badge info pulse">En cours</span>
              ) : agent.settings?.enabled && agent.settings.schedule ? (
                <span className="badge ok">Planifié</span>
              ) : (
                <span className="badge muted">Manuel</span>
              )}
            </div>
            <p className="muted">{agent.error ? agent.error.split('\n')[0] : agent.description}</p>
            {!agent.error && (
              <dl className="facts">
                <div>
                  <dt>Dernière exécution</dt>
                  <dd>{agent.lastRun ? <><StatusBadge status={agent.lastRun.status} /> {ago(agent.lastRun.started_at)}</> : 'jamais'}</dd>
                </div>
                <div>
                  <dt>Prochaine</dt>
                  <dd>{agent.nextRun ? ago(agent.nextRun) : '—'}</dd>
                </div>
                <div>
                  <dt>Modèle</dt>
                  <dd>{agent.settings?.model.replace('claude-', '')}</dd>
                </div>
              </dl>
            )}
          </a>
        ))}
        {agents?.length === 0 && (
          <div className="card empty">
            Aucun agent. Crée le premier avec <code>npm run nouvel-agent -- mon-agent "Mon agent"</code>.
          </div>
        )}
      </div>
    </>
  );
}
