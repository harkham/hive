// Une exécution de scénario : ses étapes telles qu'au lancement, où en est chacune, et ce qu'elle a rendu.
import { api, type StepRun } from '../api';
import { Markdown } from '../markdown';
import { dateTime, duration, ErrorBox, Icon, StatusBadge, TRIGGER_LABEL, usd, useData } from '../lib';
import { StepMarker, type StepState } from './Scenarios';

const stateOf = (run: StepRun | undefined, scenarioRunning: boolean): StepState => {
  if (!run) return scenarioRunning ? 'todo' : 'skipped';
  if (run.status === 'en_cours') return 'running';
  return run.status === 'termine' ? 'done' : 'failed';
};

export function ScenarioRunPage({ id }: { id: number }) {
  const { data, error } = useData(() => api.scenarioRun(id), [id], 2000);
  const { data: agents } = useData(api.agents, []);
  if (error && !data) return <ErrorBox message={error} />;
  if (!data) return <p className="muted">Chargement…</p>;

  const { run, stepRuns } = data;
  const running = run.status === 'en_cours';
  const nameOf = (agentId: string) => agents?.find((a) => a.id === agentId)?.name ?? agentId;
  // Les exécutions de chaque étape, par son id (plusieurs le jour où une étape pourra se répéter) : la dernière compte.
  const runsOf = (stepId: string) => stepRuns.filter((r) => r.scenario_step === stepId);
  const reached = run.steps.filter((s) => runsOf(s.id).length > 0).length;
  const last = run.steps.at(-1);
  const finalResult = run.status === 'termine' && last ? runsOf(last.id).at(-1)?.result : null;

  return (
    <>
      <header className="page-head hex-field">
        <div>
          <a className="crumb" href={run.scenario_id ? `#/scenarios/${run.scenario_id}` : '#/scenarios'}>
            <Icon name="back" size={16} />
            {run.name}
          </a>
          <h1>
            Exécution {run.id}
            <StatusBadge status={run.status} />
            {run.dry_run ? <span className="badge muted">Simulation</span> : null}
          </h1>
          <p className="lead task">{run.goal}</p>
        </div>
        {/* Pas de « Relancer » ici : il prendrait la place d'« Arrêter » à la fin, et un clic tardif relancerait tout. */}
        {running && (
          <div className="head-actions">
            <button className="danger" onClick={() => api.cancelScenarioRun(run.id)}>
              <Icon name="stop" size={16} />
              Arrêter
            </button>
          </div>
        )}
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
          <dt>Lancé</dt>
          <dd>{TRIGGER_LABEL[run.trigger] ?? run.trigger}</dd>
        </div>
        <div>
          <dt>Étapes</dt>
          <dd>
            {reached} sur {run.steps.length}
          </dd>
        </div>
        <div>
          <dt>Coût estimé</dt>
          <dd>{usd(stepRuns.reduce((sum, r) => sum + r.cost_usd, 0))}</dd>
        </div>
      </dl>

      {run.error && <div className="error-box">{run.error}</div>}

      <ol className="step-track">
        {run.steps.map((step, i) => {
          const runs = runsOf(step.id);
          const current = runs.at(-1);
          const state = stateOf(current, running);
          return (
            <li key={step.id} className={`step ${state}`}>
              <StepMarker n={i + 1} state={state} />
              <div className="step-body">
                <div className="row step-head">
                  <a className="step-agent" href={`#/agents/${step.agent}`}>
                    {nameOf(step.agent)}
                  </a>
                  {current ? <StatusBadge status={current.status} /> : <span className="muted small">{running ? 'À venir' : 'Pas lancée'}</span>}
                  {current && (
                    <span className="muted small">
                      {duration(current.started_at, current.ended_at)}, {usd(current.cost_usd)}
                    </span>
                  )}
                </div>
                <p className="step-task">{step.task || <span className="muted">Sa tâche habituelle</span>}</p>
                {current && current.waiting.questions > 0 && (
                  <a className="attention compact" href="#/validations">
                    <Icon name="approve" size={16} />
                    <span>Attend ta réponse à une question</span>
                    <span className="attention-cta">Répondre</span>
                  </a>
                )}
                {current && current.waiting.approvals > 0 && (
                  <a className="attention compact" href="#/validations">
                    <Icon name="approve" size={16} />
                    <span>
                      {current.waiting.approvals} action{current.waiting.approvals > 1 ? 's attendent' : ' attend'} ta décision (le scénario, lui,
                      continue)
                    </span>
                    <span className="attention-cta">Voir</span>
                  </a>
                )}
                {/* Le résultat de la dernière étape d'un scénario terminé : en entier, en dessous. */}
                {current?.result && !(finalResult && step.id === last?.id) && (
                  <div className="step-result">
                    <Markdown text={current.result} />
                  </div>
                )}
                {current?.error && <p className="bad-text small">{current.error}</p>}
                {runs.map((r) => (
                  <a key={r.id} className="small step-link" href={`#/runs/${r.id}`}>
                    Journal de l’exécution {r.id}
                  </a>
                ))}
              </div>
            </li>
          );
        })}
      </ol>

      {finalResult && (
        <section className="outcome">
          <h2>Résultat final</h2>
          <Markdown text={finalResult} />
        </section>
      )}
    </>
  );
}
