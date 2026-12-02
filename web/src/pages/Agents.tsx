// Accueil : la liste des agents, ce qu'ils ont fait et ce qu'ils feront.
import { api, type AgentSummary, type Overview } from '../api';
import { ago, dateTime, EmptyState, ErrorBox, HexGlyph, Icon, StatusBadge, useData, type AgentState } from '../lib';

const stateOf = (agent: AgentSummary): AgentState =>
  agent.error ? 'error' : agent.running ? 'running' : agent.settings?.enabled && agent.settings.schedule ? 'scheduled' : 'manual';

const STATE_LABEL: Record<AgentState, string> = {
  running: 'Au travail',
  scheduled: 'Planifié',
  manual: 'À la demande',
  error: 'Ne se charge pas',
};

export function AgentsPage({ overview }: { overview?: Overview }) {
  const { data: agents, error } = useData(api.agents, [], 4000);
  const pending = overview?.pendingApprovals ?? 0;
  const questions = overview?.pendingQuestions ?? 0;

  return (
    <>
      <header className="page-head hex-field">
        <div>
          <h1>Agents</h1>
          <p className="lead">Ils tournent sur ton serveur, chacun avec son rôle, ses outils et ce que tu leur as appris dans le carnet.</p>
        </div>
        <a className="button primary" href="#/nouvel-agent">
          Nouvel agent
        </a>
      </header>
      <ErrorBox message={error} />

      {overview?.apiKey === 'aucune' && (
        <a className="attention" href="#/reglages">
          <Icon name="key" />
          <span>Ajoute ta clé API Claude pour que les agents puissent travailler</span>
          <span className="attention-cta">Réglages</span>
        </a>
      )}

      {questions > 0 && (
        <a className="attention" href="#/validations">
          <Icon name="approve" />
          <span>
            {questions === 1 ? 'Un agent attend ta réponse à une question' : `${questions} questions attendent ta réponse`}
          </span>
          <span className="attention-cta">Répondre</span>
        </a>
      )}

      {pending > 0 && (
        <a className="attention" href="#/validations">
          <Icon name="approve" />
          <span>
            {pending} action{pending > 1 ? 's attendent' : ' attend'} ta décision
          </span>
          <span className="attention-cta">Voir</span>
        </a>
      )}

      {agents && agents.length > 0 && (
        <div className="roster" role="table" aria-label="Agents">
          <div className="roster-head" role="row">
            <span role="columnheader">Agent</span>
            <span role="columnheader">Dernière exécution</span>
            <span role="columnheader">Prochaine</span>
            <span role="columnheader">Modèle</span>
          </div>
          {agents.map((agent) => {
            const state = stateOf(agent);
            return (
              <a key={agent.id} className={`roster-row ${state}`} href={`#/agents/${agent.id}`} role="row">
                <span className="roster-id" role="cell">
                  <HexGlyph state={state} size={18} />
                  <span>
                    <strong>{agent.name}</strong>
                    <small>{STATE_LABEL[state]}</small>
                  </span>
                </span>
                <span className="roster-desc" role="cell">
                  {agent.error ? agent.error.split('\n')[0] : agent.description}
                </span>
                <span className="roster-cell" role="cell" data-label="Dernière exécution">
                  {agent.lastRun ? (
                    <>
                      <StatusBadge status={agent.lastRun.status} />
                      <span className="muted" title={dateTime(agent.lastRun.started_at)}>
                        {ago(agent.lastRun.started_at)}
                      </span>
                    </>
                  ) : (
                    <span className="muted">Jamais lancé</span>
                  )}
                </span>
                <span className="roster-cell" role="cell" data-label="Prochaine">
                  {agent.nextRun ? <span title={dateTime(agent.nextRun)}>{ago(agent.nextRun)}</span> : <span className="muted">Aucune</span>}
                </span>
                <span className="roster-cell" role="cell" data-label="Modèle">
                  {agent.settings?.model.replace('claude-', '') ?? '—'}
                </span>
              </a>
            );
          })}
        </div>
      )}

      {agents?.length === 0 && (
        <EmptyState
          icon="agents"
          title="Aucun agent pour l’instant"
          action={
            <a className="button primary" href="#/nouvel-agent">
              Créer le premier
            </a>
          }
        >
          Un agent a un rôle, des outils, et ce que tu lui apprends dans le carnet.
        </EmptyState>
      )}
    </>
  );
}
