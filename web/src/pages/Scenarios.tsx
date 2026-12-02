// Les scénarios : un programme complet que tu composes. Un but, puis des agents qui travaillent l'un après l'autre,
// chacun avec sa consigne, lancés d'une traite, à la main ou selon un horaire (src/core/scenarios.ts).
import { Suspense, lazy, useEffect, useState } from 'react';
import { END, api, type Scenario, type ScenarioInput, type ScenarioLink, type ScenarioRun, type ScenarioStep } from '../api';
import { describeCron } from '../cron-text';
import { ago, dateTime, duration, EmptyState, ErrorBox, go, Icon, StatusBadge, TRIGGER_LABEL, useData } from '../lib';
import { ScheduleField } from '../schedule';
import { LinkFields, StepMarker, backLinks, chainOf, entrySteps, isChain, isQuestion, newStepId, stepName } from '../scenario';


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
        <EmptyState
          icon="flow"
          title="Aucun scénario pour l’instant"
          action={
            <a className="button primary" href="#/scenarios/nouveau">
              Composer un scénario
            </a>
          }
        >
          Par exemple « Candidatures du jour » : Offres cherche les annonces publiées depuis hier, un agent rédige une lettre pour chacune,
          puis tu valides l’envoi. Tous les matins à 8 h, ou quand tu le lances.
        </EmptyState>
      )}
      {scenarios && scenarios.length > 0 && (
        <div className="scenario-list">
          {scenarios.map((s) => (
            <a key={s.id} className="scenario-row" href={`#/scenarios/${s.id}`}>
              <span className="scenario-name">
                <strong>{s.name}</strong>
              </span>
              <span className="scenario-chain">
                {isChain(s.steps, s.links)
                  ? s.steps.map((step) => stepName(step, agents)).join(' → ')
                  : `${s.steps.length} étapes : ${s.steps.map((step) => stepName(step, agents)).join(', ')}`}
              </span>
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

const ScenarioGraph = lazy(() => import('./ScenarioGraph'));

const emptyScenario = (): ScenarioInput => ({
  name: '',
  goal: '',
  steps: [{ id: 'e1', agent: '', task: '' }],
  links: [],
  maxCost: 2,
  enabled: false,
  schedule: null,
});
const asInput = (s: Scenario): ScenarioInput => ({
  name: s.name,
  goal: s.goal,
  steps: s.steps,
  links: s.links,
  maxCost: s.maxCost,
  enabled: s.enabled,
  schedule: s.schedule,
});
const QUESTION = '#demander';

/** Deux liens (hors retours) pour la même condition : leurs étapes partent en même temps. */
const hasParallel = (links: ScenarioLink[]) => new Set(links.map((l) => `${l.when}|${l.choice?.trim().toLowerCase() ?? ''}`)).size < links.length;

/** Un scénario : le composer (nouveau ou existant), le lancer, et ses exécutions. */
export function ScenarioPage({ id }: { id?: number }) {
  const { data: scenario, error, reload } = useData(() => (id ? api.scenario(id) : Promise.resolve(undefined)), [id], id ? 5000 : undefined);
  const { data: agents } = useData(api.agents, []);
  const [draft, setDraft] = useState<ScenarioInput>();
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string }>();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);

  // Le brouillon part du scénario enregistré (une seule fois : le rafraîchissement ne doit pas écraser ta saisie).
  useEffect(() => {
    setDraft(undefined);
    setMessage(undefined);
  }, [id]);
  useEffect(() => {
    if (!draft && (scenario || !id)) setDraft(scenario ? asInput(scenario) : emptyScenario());
  }, [scenario, id, draft]);

  const usable = (agents ?? []).filter((a) => !a.error);
  if (error && !scenario) return <ErrorBox message={error} />;
  if (!draft) return <p className="muted">Chargement…</p>;

  const { steps, links } = draft;
  const back = backLinks(steps, links);
  const entries = entrySteps(steps, links);
  const dirty = !scenario || JSON.stringify(asInput(scenario)) !== JSON.stringify(draft);
  const blockedWhy = scenario?.runningRunId != null ? 'Déjà en cours' : dirty ? 'Enregistre d’abord tes modifications' : undefined;
  const blocked = blockedWhy !== undefined;
  const set = (patch: Partial<ScenarioInput>) => {
    setDraft({ ...draft, ...patch });
    setMessage(undefined);
  };
  const setStep = (i: number, patch: Partial<ScenarioStep>) => set({ steps: steps.map((s, j) => (j === i ? { ...s, ...patch } : s)) });
  const setLinks = (next: ScenarioLink[]) => set({ links: next });
  const move = (i: number, by: -1 | 1) => {
    const next = [...steps];
    [next[i], next[i + by]] = [next[i + by]!, next[i]!];
    // Une simple suite (chaque étape vers la suivante) suit l'ordre de la liste ; un graphe garde ses liens.
    set({ steps: next, links: isChain(steps, links) ? chainOf(next) : links });
  };
  const addStep = (kind: 'agent' | 'demander') => {
    const step: ScenarioStep = kind === 'demander' ? { id: newStepId(steps), kind, agent: '', task: '' } : { id: newStepId(steps), agent: '', task: '' };
    const last = steps.at(-1);
    // La nouvelle étape suit la dernière, si celle-ci ne menait nulle part.
    const follow = last && !links.some((l) => l.from === last.id) ? [{ from: last.id, to: step.id, when: 'termine' as const }] : [];
    set({ steps: [...steps, step], links: [...links, ...follow] });
    setSelected(step.id);
  };
  const removeStep = (i: number) => {
    const gone = steps[i]!.id;
    const next = steps.filter((_, j) => j !== i);
    // Une simple suite se referme (a → c quand on retire b) ; un graphe perd seulement les liens de l'étape.
    set({ steps: next, links: isChain(steps, links) ? chainOf(next) : links.filter((l) => l.from !== gone && l.to !== gone) });
  };
  const addLink = (from: ScenarioStep) => {
    const index = steps.indexOf(from);
    // La première destination pas encore prise par cette étape (les étapes d'après, puis la fin) : pas de doublon.
    const taken = new Set(links.filter((l) => l.from === from.id).map((l) => l.to));
    const target = [...steps.slice(index + 1).map((s) => s.id), END].find((id) => !taken.has(id)) ?? steps[index + 1]?.id ?? END;
    const link: ScenarioLink = isQuestion(from) ? { from: from.id, to: target, when: 'choix', choice: '' } : { from: from.id, to: target, when: 'termine' };
    setLinks([...links, link]);
  };
  const select = (stepId: string) => {
    setSelected(stepId);
    document.getElementById(`etape-${stepId}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  async function save() {
    setSaving(true);
    try {
      // Un retour sans nombre de tours en reçoit un (2) ; les autres liens n'en ont pas besoin.
      const bodyLinks = links.map((l) => (back.has(l) ? { ...l, max: l.max ?? 2 } : { ...l, max: undefined }));
      const body = { ...draft!, links: bodyLinks, schedule: draft!.schedule?.trim() || null };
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
              : 'Un but, puis les étapes et ce qui suit chacune. Chaque agent garde son rôle, ses outils et ce que tu lui as appris ; il reçoit en plus le but, sa consigne et les résultats des étapes qui mènent à lui.'}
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
        <Suspense fallback={<p className="muted small">Chargement du schéma…</p>}>
          <ScenarioGraph
            steps={steps}
            links={links}
            agents={agents}
            selectedStep={selected}
            onStepsChange={(next) => set({ steps: next })}
            onLinksChange={setLinks}
            onSelectStep={select}
          />
        </Suspense>

        <ol className="step-track editing">
          {steps.map((step, i) => {
            const agent = usable.find((a) => a.id === step.agent);
            const question = isQuestion(step);
            const outgoing = links.map((link, index) => ({ link, index })).filter(({ link }) => link.from === step.id);
            return (
              <li key={step.id} id={`etape-${step.id}`} className={`step${selected === step.id ? ' selected' : ''}`} onFocus={() => setSelected(step.id)}>
                <StepMarker n={i + 1} state={step.agent || question ? 'ready' : 'todo'} />
                <div className="step-body">
                  <div className="row step-head">
                    <select
                      value={question ? QUESTION : step.agent}
                      onChange={(e) =>
                        setStep(
                          i,
                          e.target.value === QUESTION ? { kind: 'demander', agent: '', forEach: undefined } : { kind: undefined, agent: e.target.value },
                        )
                      }
                      aria-label={`Qui fait l’étape ${i + 1}`}
                    >
                      <option value="">Choisis un agent…</option>
                      {step.agent && !agent && <option value={step.agent}>{step.agent} (introuvable)</option>}
                      {usable.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name}
                        </option>
                      ))}
                      <option value={QUESTION}>Demander : une question pour toi</option>
                    </select>
                    <span className="step-tools">
                      <button type="button" className="ghost icon-only" onClick={() => move(i, -1)} disabled={i === 0} aria-label={`Monter l’étape ${i + 1}`}>
                        <Icon name="up" size={16} />
                      </button>
                      <button
                        type="button"
                        className="ghost icon-only"
                        onClick={() => move(i, 1)}
                        disabled={i === steps.length - 1}
                        aria-label={`Descendre l’étape ${i + 1}`}
                      >
                        <Icon name="down" size={16} />
                      </button>
                      <button type="button" className="ghost" onClick={() => removeStep(i)} disabled={steps.length === 1}>
                        Retirer
                      </button>
                    </span>
                  </div>
                  <textarea
                    rows={2}
                    value={step.task}
                    onChange={(e) => setStep(i, { task: e.target.value })}
                    aria-label={question ? `Question de l’étape ${i + 1}` : `Consigne de l’étape ${i + 1}`}
                    placeholder={
                      question
                        ? 'ex. On envoie ces candidatures ? (tu la reçois en notification, avec le résultat de l’étape d’avant)'
                        : agent?.settings?.task
                          ? `Vide : sa tâche habituelle (« ${agent.settings.task} »)`
                          : 'Sa consigne pour cette étape'
                    }
                  />
                  {!question && (
                    <>
                      <label className="check">
                        <input type="checkbox" checked={!!step.forEach} onChange={(e) => setStep(i, { forEach: e.target.checked || undefined })} />
                        Pour chaque élément de la liste donnée par l’étape d’avant (une exécution par élément)
                      </label>
                      <label className="check">
                        <input
                          type="checkbox"
                          checked={!!step.waitApprovals}
                          onChange={(e) => setStep(i, { waitApprovals: e.target.checked || undefined })}
                        />
                        Attendre mes décisions sur ses actions « avec ton accord » (un mail…) avant de continuer
                      </label>
                      <label className="field step-mail">
                        <span>Ses mails, à cette étape</span>
                        <select
                          value={step.mailValidation ?? ''}
                          onChange={(e) => setStep(i, { mailValidation: (e.target.value || undefined) as ScenarioStep['mailValidation'] })}
                        >
                          <option value="">Selon le réglage de l’agent</option>
                          <option value="avec_accord">Avec mon accord</option>
                          <option value="direct">Envoyés directement</option>
                        </select>
                      </label>
                    </>
                  )}
                  <div className="step-links">
                    <small className="muted">{entries.has(step.id) ? 'Démarre le scénario. ' : ''}Ensuite :</small>
                    {outgoing.length === 0 && <small className="muted">fin du scénario.</small>}
                    {outgoing.map(({ link, index }) => (
                      <LinkFields
                        key={index}
                        link={link}
                        from={step}
                        steps={steps}
                        agents={agents}
                        back={back.has(link)}
                        onChange={(next) => setLinks(links.map((l, j) => (j === index ? next : l)))}
                        onRemove={() => setLinks(links.filter((_, j) => j !== index))}
                      />
                    ))}
                    {!question && hasParallel(outgoing.map(({ link }) => link).filter((link) => !back.has(link))) && (
                      <small className="muted">Plusieurs suites pour la même condition : elles partent en même temps, chacune avec le résultat de cette étape.</small>
                    )}
                    <div className="row">
                      <button type="button" className="ghost small-button" onClick={() => addLink(step)}>
                        <Icon name="plus" size={14} />
                        {question ? 'Ajouter une réponse' : outgoing.length === 0 ? 'Ajouter une suite' : 'Envoyer aussi à une autre étape'}
                      </button>
                    </div>
                  </div>
                </div>
              </li>
            );
          })}
          <li className="step add">
            <StepMarker n="+" />
            <div className="step-body">
              <div className="row">
                <button type="button" onClick={() => addStep('agent')} disabled={steps.length >= 20}>
                  Ajouter une étape
                </button>
                <button type="button" className="ghost" onClick={() => addStep('demander')} disabled={steps.length >= 20}>
                  Ajouter une question pour toi
                </button>
              </div>
            </div>
          </li>
        </ol>
        <p className="muted small">
          Plusieurs suites pour la même condition partent en même temps ; une étape qui en suit plusieurs les attend toutes. Avec des sorties
          nommées, l’agent choisit la sienne. Un lien vers une étape déjà passée fait une boucle, limitée en tours. Une étape « pour chaque » reçoit sa
          liste de l’étape d’avant.
        </p>

        <h2>Garde-fous et lancement</h2>
        <div className="row form-pair">
          <label className="field narrow">
            <span>Plafond par exécution ($)</span>
            <input
              type="number"
              min={0.1}
              max={100}
              step={0.1}
              value={draft.maxCost ?? ''}
              placeholder="Sans plafond"
              onChange={(e) => set({ maxCost: e.target.value === '' ? null : Number(e.target.value) })}
            />
            <small>Vérifié avant chaque requête à Claude, de chaque étape, même en simulation. Au plus 30 exécutions d’étapes par lancement.</small>
          </label>
        </div>
        <label className="switch">
          <input type="checkbox" checked={draft.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
          <span className="switch-track" aria-hidden />
          <span>Lancer automatiquement, selon l’horaire</span>
        </label>
        <ScheduleField value={draft.schedule ?? ''} onChange={(schedule) => set({ schedule })} />
        <p className="muted small">
          Un échec sans suite prévue « si elle échoue » arrête le scénario, qui dit pourquoi et te prévient s’il a été lancé par l’horaire. Les
          actions « avec ton accord » d’une étape (un mail…) arrivent dans « À valider » ; coche « attendre mes décisions » sur l’étape pour que le
          scénario les attende avant d’aller plus loin.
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
  if (runs.length === 0)
    return (
      <EmptyState compact icon="play" title="Pas encore lancé">
        « Simuler » le fait tourner sans rien modifier.
      </EmptyState>
    );
  return (
    <div className="table-wrap">
      <table className="table">
        <thead>
          <tr>
            <th className="col-opt">N°</th>
            <th>Statut</th>
            <th>Ce qui s’est passé</th>
            <th className="col-opt">Lancé depuis</th>
            <th>Début</th>
            <th className="col-opt">Durée</th>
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
              <td className="mono muted col-opt">{run.id}</td>
              <td>
                <StatusBadge status={run.status} />
                {run.dry_run ? <span className="badge muted">Simulation</span> : null}
              </td>
              <td className="ellipsis" title={run.error ?? undefined}>
                {run.error ?? (run.status === 'termine' ? `${run.steps.length} étape${run.steps.length > 1 ? 's' : ''}` : '')}
              </td>
              <td className="col-opt">{TRIGGER_LABEL[run.trigger] ?? run.trigger}</td>
              <td title={dateTime(run.started_at)}>{ago(run.started_at)}</td>
              <td className="col-opt">{duration(run.started_at, run.ended_at)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
