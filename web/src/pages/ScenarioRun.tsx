// Une exécution de scénario : sa carte (les étapes, colorées par leur état), puis chaque étape (ce qu'elle a choisi,
// rendu, ce qui t'y attend), le résultat final et ce qui s'est passé, dans l'ordre.
import { Suspense, lazy, useState } from 'react';
import { api, END, type ResumePlan, type ScenarioRun, type StepRun, type StepState } from '../api';
import { Markdown } from '../markdown';
import { dateTime, duration, ErrorBox, fileSize, Fold, Icon, StatusBadge, TRIGGER_LABEL, usd, useData } from '../lib';
import { StepMarker, backLinks, isQuestion, stepLook, stepName } from '../scenario';
import { QuestionCard } from './Approvals';

const ScenarioGraph = lazy(() => import('./ScenarioGraph'));

/** Où en est chaque étape : enregistré par le moteur, ou déduit des exécutions (exécutions d'avant les liens). */
function statesOf(run: ScenarioRun, stepRuns: StepRun[]): Record<string, StepState> {
  if (run.state) return run.state.steps;
  // Exécution d'avant les liens : déduit des exécutions des étapes.
  return Object.fromEntries(
    run.steps.map((step) => {
      const runs = stepRuns.filter((r) => r.scenario_step === step.id);
      const last = runs.at(-1);
      const status = !last ? 'attente' : last.status === 'en_cours' ? 'en_cours' : last.status === 'termine' ? 'termine' : last.status === 'erreur' ? 'erreur' : 'annule';
      const state: StepState = {
        status,
        runIds: runs.map((r) => r.id),
        choice: null,
        list: null,
        result: last?.result ?? null,
        message: last?.error ?? null,
        items: null,
        questionId: null,
        attachRunId: last?.id ?? null,
        back: null,
      };
      return [step.id, state];
    }),
  );
}

export function ScenarioRunPage({ id }: { id: number }) {
  const { data, error, reload } = useData(() => api.scenarioRun(id), [id], 2000);
  const { data: agents } = useData(api.agents, []);
  const [selected, setSelected] = useState<string | null>(null);
  if (error && !data) return <ErrorBox message={error} />;
  if (!data) return <p className="muted">Chargement…</p>;

  const { run, cost, stepRuns, questions, resume } = data;
  const running = run.status === 'en_cours';
  const states = statesOf(run, stepRuns);
  const back = backLinks(run.steps, run.links);
  const reached = run.steps.filter((s) => (states[s.id]?.runIds.length ?? 0) > 0 || states[s.id]?.questionId).length;
  // Le résultat final : ce qu'ont rendu les étapes terminées dont aucune suite n'a tourné après elles.
  const finals =
    run.status === 'termine'
      ? run.steps.filter((step) => {
          const state = states[step.id];
          if (state?.status !== 'termine' || !state.result) return false;
          const next = run.links.filter((l) => l.from === step.id && !back.has(l) && l.to !== END).map((l) => states[l.to]?.status);
          return !next.some((status) => status === 'termine' || status === 'erreur');
        })
      : [];
  const select = (stepId: string) => {
    setSelected(stepId);
    document.getElementById(`etape-${stepId}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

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
          <dt title="Les étapes, et les tâches qu’elles ont confiées à d’autres agents">Coût estimé</dt>
          <dd>
            {usd(cost)}
            {run.max_cost !== null && <span className="muted"> / {usd(run.max_cost)}</span>}
          </dd>
        </div>
      </dl>

      {run.error && <div className="error-box">{run.error}</div>}

      {/* Sous l'erreur, pas à la place d'« Arrêter » : un clic tardif sur « Arrêter » ne relance rien. */}
      {resume && (
        <Reprise
          run={run}
          plan={resume}
          name={(stepId) => {
            const step = run.steps.find((s) => s.id === stepId)!;
            return `étape ${run.steps.indexOf(step) + 1} (${stepName(step, agents)})`;
          }}
          onResumed={reload}
        />
      )}

      {run.steps.length > 1 && (
        <Suspense fallback={null}>
          <div className="panel flow-panel">
            <ScenarioGraph steps={run.steps} links={run.links} agents={agents} states={states} running={running} selectedStep={selected} onSelectStep={select} />
          </div>
        </Suspense>
      )}

      <ol className="step-track">
        {run.steps.map((step, i) => {
          const state = states[step.id]!;
          const look = stepLook(state.status, running);
          const runs = stepRuns.filter((r) => r.scenario_step === step.id);
          const current = runs.at(-1);
          const question = questions.find((q) => q.id === state.questionId);
          const isFinal = finals.includes(step);
          return (
            <li key={step.id} id={`etape-${step.id}`} className={`step ${look.marker}${selected === step.id ? ' selected' : ''}`}>
              <StepMarker n={i + 1} state={look.marker} />
              <div className="step-body">
                <div className="row step-head">
                  {isQuestion(step) ? (
                    <span className="step-agent">Demander</span>
                  ) : (
                    <a className="step-agent" href={`#/agents/${step.agent}`}>
                      {stepName(step, agents)}
                    </a>
                  )}
                  <span className={`badge ${look.tone}`}>{look.label}</span>
                  {step.forEach && <span className="badge muted">pour chaque</span>}
                  {state.items && (
                    <span className="muted small">
                      {state.items.done} sur {state.items.total} élément{state.items.total > 1 ? 's' : ''}
                      {state.items.failed > 0 && `, ${state.items.failed} en échec`}
                    </span>
                  )}
                  {current && (
                    <span className="muted small">
                      {runs.length > 1 ? `${runs.length} exécutions, ` : ''}
                      {usd(runs.reduce((sum, r) => sum + r.cost_usd, 0))}
                    </span>
                  )}
                </div>
                <p className="step-task">{step.task || <span className="muted">Sa tâche habituelle</span>}</p>
                {state.back && (
                  <p className="muted small">
                    Relancée par un retour (tour {state.back.turn} sur {state.back.max}).
                  </p>
                )}
                {state.choice && <p className="step-choice">{isQuestion(step) ? 'Réponse' : 'A choisi'} « {state.choice} »</p>}
                {question?.status === 'en_attente' && <QuestionCard question={question} agentName={run.name} onAnswered={reload} />}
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
                      {current.waiting.approvals} action{current.waiting.approvals > 1 ? 's attendent' : ' attend'} ta décision
                      {step.waitApprovals ? ' (le scénario l’attend)' : ' (le scénario, lui, continue)'}
                    </span>
                    <span className="attention-cta">Voir</span>
                  </a>
                )}
                {state.result && !isFinal && (
                  <div className="step-result">
                    <Markdown text={state.result} />
                  </div>
                )}
                {state.message && state.status !== 'termine' && <p className={state.status === 'erreur' ? 'bad-text small' : 'muted small'}>{state.message}</p>}
                {runs.length > 0 && (
                  <span className="step-links-runs">
                    {runs.map((r) => (
                      <a key={r.id} className="small step-link" href={`#/runs/${r.id}`}>
                        Journal {r.scenario_item !== null ? `de l’élément ${r.scenario_item + 1}` : runs.length > 1 ? `n°${r.id}` : 'de l’exécution'}
                      </a>
                    ))}
                  </span>
                )}
              </div>
            </li>
          );
        })}
      </ol>

      {finals.map((step) => (
        <section key={step.id} className="outcome">
          <h2>{finals.length > 1 ? `Résultat de l’étape ${run.steps.indexOf(step) + 1} · ${stepName(step, agents)}` : 'Résultat final'}</h2>
          <Markdown text={states[step.id]!.result!} />
        </section>
      ))}

      <ScenarioFiles
        id={run.id}
        refresh={`${run.status}-${stepRuns.length}`}
        label={(stepId) => {
          const step = run.steps.find((s) => s.id === stepId);
          return step ? `de l’étape ${run.steps.indexOf(step) + 1} (${stepName(step, agents)})` : '';
        }}
      />

      {run.state && run.state.trace.length > 0 && (
        <Fold summary={`Ce qui s’est passé (${run.state.trace.length})`}>
          <ol className="scenario-trace">
            {run.state.trace.map((entry, i) => (
              <li key={i}>
                <time>{new Date(entry.at).toLocaleTimeString('fr-FR')}</time> {entry.text}
              </li>
            ))}
          </ol>
        </Fold>
      )}
    </>
  );
}

/**
 * Reprendre une exécution en échec, arrêtée ou coupée : avant le clic, ce qui repart (et se paie, repose ses questions)
 * et ce qui garde son résultat.
 */
function Reprise({ run, plan, name, onResumed }: { run: ScenarioRun; plan: ResumePlan; name: (stepId: string) => string; onResumed: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  if (plan.refus) return <p className="muted small">{plan.refus}</p>;
  const list = (ids: string[]) => ids.map(name).join(', ');
  const several = (ids: string[], one: string, many: string) => (ids.length > 1 ? many : one);
  const resume = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await api.resumeScenarioRun(run.id);
      onResumed();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="panel reprise">
      <ul>
        {plan.redo.length > 0 ? (
          <li>
            {several(plan.redo, 'Repart', 'Repartent')} de zéro : {list(plan.redo)}, puis la suite.
          </li>
        ) : (
          <li>La suite repart.</li>
        )}
        {plan.kept.length > 0 && (
          <li>
            {several(plan.kept, 'Garde son résultat, sans être relancée', 'Gardent leur résultat, sans être relancées')} : {list(plan.kept)}.
          </li>
        )}
        {plan.pendingApprovals > 0 && (
          <li>
            {plan.pendingApprovals} action{plan.pendingApprovals > 1 ? 's' : ''} en attente de ces étapes {plan.pendingApprovals > 1 ? 'seront refusées' : 'sera refusée'} : l’étape
            les refera.
          </li>
        )}
      </ul>
      <p className="muted small">
        Une étape qui repart est refaite en entier, même ce qu’elle avait déjà fait (un mail déjà envoyé repartirait). Les étapes gardent leur tâche du
        lancement ; les agents ont leur rôle et leurs réglages d’aujourd’hui.
        {plan.filesUntil && ` Ses fichiers sont gardés jusqu’au ${dateTime(plan.filesUntil)}.`}
      </p>
      <ErrorBox message={error} />
      <div>
        <button className="primary" onClick={() => void resume()} disabled={busy}>
          <Icon name="play" size={16} />
          {run.status === 'erreur' ? 'Reprendre à l’étape en échec' : 'Reprendre où il s’est arrêté'}
        </button>
      </div>
    </section>
  );
}

/**
 * Les fichiers du scénario : téléchargeables jusqu'à sa fin (ou jusqu'à ta dernière décision sur ses actions), et
 * 24 heures de plus s'il a échoué, été arrêté ou coupé (de quoi le reprendre).
 */
function ScenarioFiles({ id, refresh, label }: { id: number; refresh: string; label: (stepId: string) => string }) {
  const { data: files } = useData(() => api.scenarioRunFiles(id), [id, refresh]);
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
              {fileSize(f.size)}
              {f.step ? `, ${label(f.step)}` : ''}
              {f.purged_at && ', effacé à la fin du scénario'}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
