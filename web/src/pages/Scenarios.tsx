// Les scénarios : un programme complet que tu composes. Un but, puis des agents qui travaillent l'un après l'autre,
// chacun avec sa consigne, lancés d'une traite, à la main ou selon un horaire (src/core/scenarios.ts).
import { useEffect, useState } from 'react';
import { api, type AgentSummary, type Scenario, type ScenarioInput, type ScenarioRun, type ScenarioStep } from '../api';
import { describeCron } from '../cron-text';
import { ago, dateTime, duration, ErrorBox, go, Icon, StatusBadge, TRIGGER_LABEL, useData } from '../lib';
import { ScheduleField } from '../schedule';

/** Où en est une étape : son numéro dans une alvéole, dont la couleur dit son état. */
export type StepState = 'todo' | 'ready' | 'running' | 'done' | 'failed' | 'skipped';
export function StepMarker({ n, state = 'todo' }: { n: number | '+'; state?: StepState }) {
  return (
    <svg className={`step-marker ${state}`} width="32" height="32" viewBox="0 0 32 32" aria-hidden>
      <path d="M16 2.5 27.7 9.25v13.5L16 29.5 4.3 22.75V9.25z" />
      <text x="16" y="16" dominantBaseline="central" textAnchor="middle">
        {n}
      </text>
    </svg>
  );
}

const nameOf = (agents: AgentSummary[] | undefined, id: string) => agents?.find((a) => a.id === id)?.name ?? `${id} (introuvable)`;

const launchInfo = (scenario: Scenario) =>
  scenario.enabled && scenario.schedule
    ? `${describeCron(scenario.schedule)}${scenario.nextRun ? `, prochain ${ago(scenario.nextRun)}` : ''}`
    : 'À la demande';

export function ScenariosPage() {
  const { data: scenarios, error } = useData(api.scenarios, [], 5000);
  const { data: agents } = useData(api.agents, []);
  return (
    <>
      <header className="page-head hex-field">
        <div>
          <h1>Scénarios</h1>
          <p className="lead">
            Un programme complet : un but, puis des agents qui travaillent l’un après l’autre, chacun avec sa consigne. Chaque étape reçoit le
            résultat de la précédente.
          </p>
        </div>
        <a className="button primary" href="#/scenarios/nouveau">
          Nouveau scénario
        </a>
      </header>
      <ErrorBox message={error} />
      {scenarios?.length === 0 && (
        <div className="empty-state">
          <strong>Aucun scénario pour l’instant</strong>
          <p className="muted">
            Par exemple « Candidatures du jour » : Offres cherche les annonces publiées depuis hier, un agent rédige une lettre pour les meilleures,
            puis un autre prépare l’envoi. Tous les matins à 8 h, ou quand tu le lances.
          </p>
          <a className="button primary" href="#/scenarios/nouveau">
            Composer un scénario
          </a>
        </div>
      )}
      {scenarios && scenarios.length > 0 && (
        <div className="scenario-list">
          {scenarios.map((s) => (
            <a key={s.id} className="scenario-row" href={`#/scenarios/${s.id}`}>
              <span className="scenario-name">
                <strong>{s.name}</strong>
                {s.runningRunId !== null && <span className="badge info">En cours</span>}
              </span>
              <span className="scenario-chain">{s.steps.map((step) => nameOf(agents, step.agent)).join(' → ')}</span>
              <span className="scenario-meta">{launchInfo(s)}</span>
              <span className="scenario-meta">
                {s.lastRun ? (
                  <>
                    <StatusBadge status={s.lastRun.status} />
                    <span title={dateTime(s.lastRun.started_at)}>{ago(s.lastRun.started_at)}</span>
                  </>
                ) : (
                  <span className="muted">Jamais lancé</span>
                )}
              </span>
            </a>
          ))}
        </div>
      )}
    </>
  );
}

const EMPTY: ScenarioInput = { name: '', goal: '', steps: [{ agent: '', task: '' }], enabled: false, schedule: null };
const asInput = (s: Scenario): ScenarioInput => ({ name: s.name, goal: s.goal, steps: s.steps, enabled: s.enabled, schedule: s.schedule });

/** Un scénario : le composer (nouveau ou existant), le lancer, et ses exécutions. */
export function ScenarioPage({ id }: { id?: number }) {
  const { data: scenario, error, reload } = useData(() => (id ? api.scenario(id) : Promise.resolve(undefined)), [id], id ? 5000 : undefined);
  const { data: agents } = useData(api.agents, []);
  const [draft, setDraft] = useState<ScenarioInput>();
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string }>();
  const [confirmDelete, setConfirmDelete] = useState(false);

  // Le brouillon part du scénario enregistré (une seule fois : le rafraîchissement ne doit pas écraser ta saisie).
  useEffect(() => {
    setDraft(undefined);
    setMessage(undefined);
  }, [id]);
  useEffect(() => {
    if (!draft && (scenario || !id)) setDraft(scenario ? asInput(scenario) : EMPTY);
  }, [scenario, id, draft]);

  const usable = (agents ?? []).filter((a) => !a.error);
  if (error && !scenario) return <ErrorBox message={error} />;
  if (!draft) return <p className="muted">Chargement…</p>;

  const dirty = !scenario || JSON.stringify(asInput(scenario)) !== JSON.stringify(draft);
  const blockedWhy = scenario?.runningRunId != null ? 'Déjà en cours' : dirty ? 'Enregistre d’abord tes modifications' : undefined;
  const blocked = blockedWhy !== undefined;
  const set = (patch: Partial<ScenarioInput>) => {
    setDraft({ ...draft, ...patch });
    setMessage(undefined);
  };
  const setStep = (i: number, patch: Partial<ScenarioStep>) => set({ steps: draft.steps.map((s, j) => (j === i ? { ...s, ...patch } : s)) });
  const move = (i: number, by: -1 | 1) => {
    const steps = [...draft.steps];
    [steps[i], steps[i + by]] = [steps[i + by]!, steps[i]!];
    set({ steps });
  };

  async function save() {
    setSaving(true);
    try {
      const body = { ...draft!, schedule: draft!.schedule?.trim() || null };
      if (draft!.steps.some((s) => !s.agent)) throw new Error('Choisis un agent pour chaque étape.');
      const saved = scenario ? await api.updateScenario(scenario.id, body) : await api.createScenario(body);
      setDraft(asInput(saved));
      setMessage({ ok: true, text: 'Enregistré.' });
      if (!scenario) go(`/scenarios/${saved.id}`);
      else await reload();
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
    setSaving(false);
  }

  async function launch(dryRun: boolean) {
    try {
      const { scenarioRunId } = await api.startScenario(scenario!.id, dryRun);
      go(`/scenario-runs/${scenarioRunId}`);
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
  }

  async function remove() {
    try {
      await api.deleteScenario(scenario!.id);
      go('/scenarios');
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
  }

  return (
    <>
      <header className="page-head hex-field">
        <div>
          <a className="crumb" href="#/scenarios">
            <Icon name="back" size={16} />
            Scénarios
          </a>
          <h1>{scenario?.name ?? 'Nouveau scénario'}</h1>
          <p className="lead">
            {scenario
              ? launchInfo(scenario)
              : 'Un but, puis les étapes dans l’ordre. Chaque agent garde son rôle, ses outils et ce que tu lui as appris ; il reçoit en plus le but, sa consigne et le résultat de l’étape d’avant.'}
          </p>
          {scenario?.runningRunId != null && (
            <p className="run-origin">
              <a href={`#/scenario-runs/${scenario.runningRunId}`}>En cours : suivre l’exécution {scenario.runningRunId}</a>
            </p>
          )}
        </div>
        {scenario && (
          // Les boutons restent à leur place pendant une exécution (grisés) : rien ne prend leur place sous ton doigt.
          <div className="head-actions">
            <button onClick={() => launch(true)} disabled={blocked} title={blockedWhy}>
              Simuler
            </button>
            <button className="primary" onClick={() => launch(false)} disabled={blocked} title={blockedWhy}>
              <Icon name="play" size={16} />
              Lancer
            </button>
          </div>
        )}
      </header>

      <form
        className="panel form compact-form scenario-form"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <label className="field">
          <span>Nom</span>
          <input value={draft.name} onChange={(e) => set({ name: e.target.value })} placeholder="ex. Candidatures du jour" required maxLength={80} />
        </label>
        <label className="field">
          <span>But</span>
          <textarea
            rows={3}
            value={draft.goal}
            onChange={(e) => set({ goal: e.target.value })}
            placeholder="ex. Trouver des offres de développeur React à Rennes et préparer mes candidatures."
            required
          />
          <small>La consigne principale : chaque étape la reçoit, pour savoir à quoi sert son travail.</small>
        </label>

        <h2>Étapes</h2>
        <ol className="step-track editing">
          {draft.steps.map((step, i) => {
            const agent = usable.find((a) => a.id === step.agent);
            return (
              <li key={step.id ?? `nouvelle-${i}`} className="step">
                <StepMarker n={i + 1} state={step.agent ? 'ready' : 'todo'} />
                <div className="step-body">
                  <div className="row step-head">
                    <select value={step.agent} onChange={(e) => setStep(i, { agent: e.target.value })} aria-label={`Agent de l’étape ${i + 1}`}>
                      <option value="">Choisis un agent…</option>
                      {step.agent && !agent && <option value={step.agent}>{step.agent} (introuvable)</option>}
                      {usable.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name}
                        </option>
                      ))}
                    </select>
                    <span className="step-tools">
                      <button type="button" className="ghost icon-only" onClick={() => move(i, -1)} disabled={i === 0} aria-label={`Monter l’étape ${i + 1}`}>
                        <Icon name="up" size={16} />
                      </button>
                      <button
                        type="button"
                        className="ghost icon-only"
                        onClick={() => move(i, 1)}
                        disabled={i === draft.steps.length - 1}
                        aria-label={`Descendre l’étape ${i + 1}`}
                      >
                        <Icon name="down" size={16} />
                      </button>
                      <button
                        type="button"
                        className="ghost"
                        onClick={() => set({ steps: draft.steps.filter((_, j) => j !== i) })}
                        disabled={draft.steps.length === 1}
                      >
                        Retirer
                      </button>
                    </span>
                  </div>
                  <textarea
                    rows={2}
                    value={step.task}
                    onChange={(e) => setStep(i, { task: e.target.value })}
                    aria-label={`Consigne de l’étape ${i + 1}`}
                    placeholder={agent?.settings?.task ? `Vide : sa tâche habituelle (« ${agent.settings.task} »)` : 'Sa consigne pour cette étape'}
                  />
                  <small className="muted">{i === 0 ? 'Commence le scénario.' : `Reçoit le résultat de l’étape ${i}.`}</small>
                </div>
              </li>
            );
          })}
          <li className="step add">
            <StepMarker n="+" />
            <div className="step-body">
              <div className="row">
                <button type="button" onClick={() => set({ steps: [...draft.steps, { agent: '', task: '' }] })} disabled={draft.steps.length >= 12}>
                  Ajouter une étape
                </button>
              </div>
            </div>
          </li>
        </ol>

        <h2>Lancement</h2>
        <label className="switch">
          <input type="checkbox" checked={draft.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
          <span className="switch-track" aria-hidden />
          <span>Lancer automatiquement, selon l’horaire</span>
        </label>
        <ScheduleField value={draft.schedule ?? ''} onChange={(schedule) => set({ schedule })} />
        <p className="muted small">
          Une étape en échec arrête la suite, comme un agent déjà occupé ou à son plafond : le scénario dit pourquoi, et te prévient s’il a été
          lancé par l’horaire. Les actions « avec ton accord » arrivent dans « À valider », sans que le scénario les attende.
        </p>

        <div className="row">
          <button className="primary" type="submit" disabled={saving || !dirty || !draft.name.trim() || !draft.goal.trim()}>
            {saving ? 'Enregistrement…' : scenario ? 'Enregistrer' : 'Créer le scénario'}
          </button>
          {!scenario && (
            <a className="button ghost" href="#/scenarios">
              Annuler
            </a>
          )}
          {message && <span className={message.ok ? 'muted small' : 'bad-text small'}>{message.text}</span>}
          {scenario && !confirmDelete && (
            <button type="button" className="ghost push-right" onClick={() => setConfirmDelete(true)}>
              Supprimer
            </button>
          )}
        </div>
        {scenario && confirmDelete && (
          <div className="field">
            <span>
              Supprimer <strong>{scenario.name}</strong> ? Ses exécutions restent, avec leurs étapes.
            </span>
            <div className="row">
              <button type="button" className="danger" onClick={remove}>
                Confirmer la suppression
              </button>
              <button type="button" className="ghost" onClick={() => setConfirmDelete(false)}>
                Annuler
              </button>
            </div>
          </div>
        )}
      </form>

      {scenario && (
        <>
          <h2 className="section-title">Exécutions</h2>
          <ScenarioRunsTable runs={scenario.runs} />
        </>
      )}
    </>
  );
}

function ScenarioRunsTable({ runs }: { runs: ScenarioRun[] }) {
  if (runs.length === 0) return <p className="muted empty-line">Pas encore lancé. « Simuler » le fait tourner sans rien modifier.</p>;
  return (
    <div className="table-wrap">
      <table className="table">
        <thead>
          <tr>
            <th>N°</th>
            <th>Statut</th>
            <th>Ce qui s’est passé</th>
            <th>Lancé depuis</th>
            <th>Début</th>
            <th>Durée</th>
          </tr>
        </thead>
        <tbody>
          {runs.map((run) => (
            <tr
              key={run.id}
              onClick={() => go(`/scenario-runs/${run.id}`)}
              onKeyDown={(e) => e.key === 'Enter' && go(`/scenario-runs/${run.id}`)}
              tabIndex={0}
              className="clickable"
            >
              <td className="mono muted">{run.id}</td>
              <td>
                <StatusBadge status={run.status} />
                {run.dry_run ? <span className="badge muted">Simulation</span> : null}
              </td>
              <td className="ellipsis" title={run.error ?? undefined}>
                {run.error ?? (run.status === 'termine' ? `${run.steps.length} étape${run.steps.length > 1 ? 's' : ''}` : '')}
              </td>
              <td>{TRIGGER_LABEL[run.trigger] ?? run.trigger}</td>
              <td title={dateTime(run.started_at)}>{ago(run.started_at)}</td>
              <td>{duration(run.started_at, run.ended_at)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
