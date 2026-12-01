// Page d'un agent : le lancer, voir ses exécutions, régler sa planification, lire et modifier son harnais.
import { useEffect, useState, type ReactNode } from 'react';
import {
  api,
  toolsApi,
  type Access,
  type AfterRule,
  type AgentDetail,
  type Overview,
  type Settings,
  type SourceTool,
  type ToolSource,
  type WatchState,
} from '../api';
import {
  AccessBadge,
  ago,
  Code,
  dateTime,
  duration,
  ErrorBox,
  Fold,
  go,
  Icon,
  Json,
  languageOf,
  SettingRow,
  StatusBadge,
  TRIGGER_LABEL,
  usd,
  useData,
} from '../lib';
import { describeCron } from '../cron-text';

const TABS = [
  ['lancer', 'Lancer'],
  ['code', 'Harnais'],
  ['reglages', 'Réglages'],
  ['outils', 'Outils'],
  ['etat', 'État'],
] as const;
type Tab = (typeof TABS)[number][0];

export function AgentPage({ id, tab: tabParam, overview }: { id: string; tab?: string; overview?: Overview }) {
  const { data: agent, error, reload } = useData(() => api.agent(id), [id], 5000);
  const tab: Tab = TABS.some(([key]) => key === tabParam) ? (tabParam as Tab) : 'lancer';
  const setTab = (key: Tab) => go(`/agents/${id}${key === 'lancer' ? '' : `/${key}`}`);

  if (error && !agent) return <ErrorBox message={error} />;
  if (!agent) return <p className="muted">Chargement…</p>;

  return (
    <>
      <header className="page-head hex-field agent-head">
        <div>
          <a className="crumb" href="#/">
            <Icon name="back" size={16} />
            Agents
          </a>
          <h1>{agent.name}</h1>
          <p className="lead" title={agent.description}>
            {agent.description}
          </p>
          <p className="agent-meta">
            {agent.running && <span className="badge info">Au travail</span>}
            {agent.settings?.enabled && agent.settings.schedule ? (
              <span>
                {agent.settings.watch ? 'Seulement s’il y a du nouveau' : 'Planifié'}
                {agent.nextRun && <>, prochain lancement {ago(agent.nextRun)}</>}
              </span>
            ) : (
              !agent.error && <span>À la demande</span>
            )}
            {agent.settings && <span>{agent.settings.model.replace('claude-', '')}</span>}
            {agent.harnessName && (
              <span title={`harnais/${agent.harness}/harnais.ts`}>
                Harnais <strong>{agent.harnessName}</strong>
              </span>
            )}
          </p>
        </div>
      </header>

      {agent.error && (
        <div className="error-box">
          <strong>Cet agent ne se charge pas.</strong> Vérifie <code>data/agents/{agent.id}/agent.json</code> et son harnais :
          <pre>{agent.error}</pre>
          <DeleteAgent agent={agent} />
        </div>
      )}

      <div className="tabs" role="tablist">
        {TABS.filter(([key]) => !agent.error || key === 'code').map(([key, label]) => (
          <button key={key} role="tab" aria-selected={tab === key} className={tab === key ? 'active' : ''} onClick={() => setTab(key)}>
            {label}
          </button>
        ))}
      </div>

      {tab === 'lancer' && !agent.error && <LaunchTab agent={agent} />}
      {(tab === 'code' || agent.error) && <CodeTab agent={agent} />}
      {tab === 'reglages' && !agent.error && (
        <>
          <SettingsTab agent={agent} models={overview?.models ?? []} onSaved={reload} />
        </>
      )}
      {tab === 'outils' && !agent.error && <ToolsTab agent={agent} />}
      {tab === 'etat' && !agent.error && <StateTab agent={agent} />}
    </>
  );
}

function LaunchTab({ agent }: { agent: AgentDetail }) {
  const [task, setTask] = useState('');
  const [dryRun, setDryRun] = useState(false);
  const [error, setError] = useState<string>();
  const { data: runs } = useData(() => api.runs(agent.id, 30), [agent.id], 3000);

  async function launch() {
    try {
      const { runId } = await api.startRun(agent.id, task, dryRun);
      go(`/runs/${runId}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <>
      <section className="composer">
        <label htmlFor="task" className="composer-label">
          Que doit faire {agent.name} ?
        </label>
        <textarea
          id="task"
          rows={3}
          value={task}
          onChange={(e) => setTask(e.target.value)}
          placeholder={agent.settings?.task}
          onKeyDown={(e) => (e.metaKey || e.ctrlKey) && e.key === 'Enter' && launch()}
        />
        <div className="composer-bar">
          <label className="switch">
            <input type="checkbox" checked={dryRun} onChange={(e) => setDryRun(e.target.checked)} />
            <span className="switch-track" aria-hidden />
            <span>
              Simulation
              <small>Les outils qui écrivent ne s’exécutent pas</small>
            </span>
          </label>
          <span className="composer-hint">Laisse vide pour la tâche habituelle. ⌘ Entrée pour lancer.</span>
          <button className="primary" onClick={launch}>
            <Icon name="play" size={16} />
            Lancer
          </button>
        </div>
        <ErrorBox message={error} />
      </section>

      <h2 className="section-title">Exécutions</h2>
      <RunsTable runs={runs ?? []} />
    </>
  );
}

export function RunsTable({
  runs,
  showAgent,
  agentName = (id) => id,
  empty = 'Aucune exécution pour l’instant. Lance l’agent pour voir son journal ici.',
}: {
  runs: import('../api').Run[];
  showAgent?: boolean;
  /** Le nom d'un agent d'après son identifiant (colonne Agent). */
  agentName?: (id: string) => string;
  empty?: string;
}) {
  if (runs.length === 0) return <p className="muted empty-line">{empty}</p>;
  return (
    <div className="table-wrap">
      <table className="table">
        <thead>
          <tr>
            <th>N°</th>
            {showAgent && <th>Agent</th>}
            <th>Statut</th>
            <th>Tâche</th>
            <th>Lancée depuis</th>
            <th>Début</th>
            <th>Durée</th>
            <th className="num">Coût</th>
          </tr>
        </thead>
        <tbody>
          {runs.map((run) => (
            <tr
              key={run.id}
              onClick={() => go(`/runs/${run.id}`)}
              onKeyDown={(e) => e.key === 'Enter' && go(`/runs/${run.id}`)}
              tabIndex={0}
              className="clickable"
            >
              <td className="mono muted">{run.id}</td>
              {showAgent && <td>{agentName(run.agent_id)}</td>}
              <td>
                <StatusBadge status={run.status} />
                {run.dry_run ? <span className="badge muted">Simulation</span> : null}
              </td>
              <td className="ellipsis" title={run.task}>
                {run.task}
              </td>
              <td>{TRIGGER_LABEL[run.trigger] ?? run.trigger}</td>
              <td title={dateTime(run.started_at)}>{ago(run.started_at)}</td>
              <td>{duration(run.started_at, run.ended_at)}</td>
              <td className="num">{usd(run.cost_usd)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function CodeTab({ agent }: { agent: AgentDetail }) {
  const [file, setFile] = useState(agent.files[0] ?? 'instructions.md');
  const { data, error, reload } = useData(() => api.file(agent.id, file), [agent.id, file]);
  const [draft, setDraft] = useState<string>();
  const [message, setMessage] = useState<string>();

  useEffect(() => {
    setDraft(undefined);
    setMessage(undefined);
  }, [file]);

  async function save() {
    if (draft === undefined) return;
    try {
      const { restart } = await api.saveFile(agent.id, file, draft);
      setDraft(undefined);
      setMessage(restart ? 'Enregistré. Le serveur redémarre pour recharger le harnais…' : 'Enregistré. Pris en compte à la prochaine exécution.');
      setTimeout(reload, restart ? 1500 : 0);
    } catch (e) {
      setMessage(e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <section>
      <div className="row between">
        <div className="file-tabs">
          {agent.files.map((name) => (
            <button key={name} className={name === file ? 'active' : ''} onClick={() => setFile(name)}>
              {name}
            </button>
          ))}
        </div>
        {data?.editable && draft === undefined && <button onClick={() => setDraft(data.content)}>Modifier</button>}
        {draft !== undefined && (
          <div className="row">
            <button onClick={() => setDraft(undefined)}>Annuler</button>
            <button className="primary" onClick={save}>
              Enregistrer
            </button>
          </div>
        )}
      </div>
      {message && <p className="notice">{message}</p>}
      <ErrorBox message={error} />
      <p className="muted small">
        {file === 'harnais.ts'
          ? `La boucle de l’agent, partagée par tous les agents qui ont choisi le harnais « ${agent.harnessName} » : la modifier change leur comportement à tous.`
          : 'Son rôle, relu à chaque exécution : une modification compte dès la suivante.'}
      </p>
      {draft !== undefined ? (
        <textarea className="editor" value={draft} onChange={(e) => setDraft(e.target.value)} spellCheck={false} />
      ) : (
        data && <Code code={data.content} language={languageOf(file)} />
      )}
      <Fold summary="Déboguer ce harnais pas à pas">
        <p>Depuis le dossier du projet, sur ton Mac :</p>
        <pre className="code">{`npm run agent -- ${agent.id} --simulation "une tâche"   # journal en direct dans le terminal
npm run agent:debug -- ${agent.id} "une tâche"         # attend le débogueur (port 9229)`}</pre>
        <p className="muted">
          Dans WebStorm : Run → Attach to Node.js/Chrome (port 9229), ou une configuration Node.js qui lance <code>src/cli.ts</code>{' '}
          avec les arguments <code>{agent.id} "une tâche"</code>. Pose un point d’arrêt dans{' '}
          <code>harnais/{agent.harness}/harnais.ts</code>.
          {file === 'harnais.ts' && !data?.editable && ' Ici, le code est en lecture seule : il vient du dépôt, modifie-le sur ton Mac puis redéploie.'}
        </p>
      </Fold>
    </section>
  );
}

const PRESETS: Array<[string, string]> = [
  ['Tous les jours à 8 h', '0 8 * * *'],
  ['En semaine à 8 h', '0 8 * * 1-5'],
  ['Toutes les heures', '0 * * * *'],
  ['Toutes les 15 minutes', '*/15 * * * *'],
  ['Le lundi à 9 h', '0 9 * * 1'],
  ['Le 1er du mois à 9 h', '0 9 1 * *'],
];

// « Réflexion faible », « réflexion moyenne »… (l'effort, dit au féminin de « réflexion »).
const EFFORT_LABEL: Record<Settings['effort'], string> = { low: 'faible', medium: 'moyenne', high: 'élevée', xhigh: 'très élevée', max: 'maximale' };

/** Enregistre ce qu'une ligne a changé, et dit ce qu'il en est à côté du bouton. */
function useSaver(onSaved: () => void) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string }>();
  async function run(action: () => Promise<unknown>, success = 'Enregistré.') {
    setBusy(true);
    setMessage(undefined);
    try {
      await action();
      setMessage({ ok: true, text: success });
      onSaved();
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
    setBusy(false);
  }
  const feedback = message && <span className={message.ok ? 'muted small' : 'bad-text small'}>{message.text}</span>;
  return { busy, run, feedback };
}

/** L'onglet Réglages : une ligne par réglage, ce qui compte en une phrase, qu'on déplie pour le changer. */
function SettingsTab({ agent, models, onSaved }: { agent: AgentDetail; models: string[]; onSaved: () => void }) {
  return (
    <div className="source-list">
      <TriggerRow agent={agent} onSaved={onSaved} />
      <HookRow agent={agent} />
      <TaskRow agent={agent} onSaved={onSaved} />
      <ModelRow agent={agent} models={models} onSaved={onSaved} />
      <BudgetRow agent={agent} onSaved={onSaved} />
      <IdentityRow agent={agent} onSaved={onSaved} />
      {agent.id !== 'hive' && (
        <SettingRow id="agent-suppression" state="neutre" name="Supprimer" info="Son dossier, ses réglages et ses outils ; ses exécutions restent dans l’Historique">
          <DeleteAgent agent={agent} />
        </SettingRow>
      )}
    </div>
  );
}

/** Quand l'agent travaille seul : l'horaire (dit en français), et « seulement s'il y a du nouveau ». */
function TriggerRow({ agent, onSaved }: { agent: AgentDetail; onSaved: () => void }) {
  const settings = agent.settings!;
  const [enabled, setEnabled] = useState(settings.enabled);
  const [schedule, setSchedule] = useState(settings.schedule ?? '');
  const [watch, setWatch] = useState(settings.watch);
  const [after, setAfter] = useState<AfterRule[]>(settings.after);
  const { data: agents } = useData(api.agents, []);
  const others = (agents ?? []).filter((a) => a.id !== agent.id && !a.error);
  const nameOf = (id: string) => agents?.find((a) => a.id === id)?.name ?? id;
  // Les réglages enregistrés : « Vérifier maintenant » utilise ceux-là, pas ce qui est en cours de saisie.
  const [saved, setSaved] = useState<Settings>(settings);
  // Les paramètres de l'outil surveillé, tels que tu les tapes (du JSON, pas toujours valide pendant la saisie).
  const [watchInput, setWatchInput] = useState(JSON.stringify(settings.watch?.input ?? {}));
  const [preview, setPreview] = useState<{ next: string[] } | { error: string }>();
  const { busy, run, feedback } = useSaver(onSaved);

  useEffect(() => {
    if (!schedule.trim()) return setPreview(undefined);
    const timer = setTimeout(() => api.previewSchedule(schedule.trim()).then(setPreview), 300);
    return () => clearTimeout(timer);
  }, [schedule]);

  const auto = settings.enabled && !!settings.schedule;
  const chained = settings.after.length > 0 ? `après ${[...new Set(settings.after.map((r) => nameOf(r.agent)))].join(', ')}` : '';
  const scheduled = auto
    ? `${describeCron(settings.schedule!)}${settings.watch ? ', seulement s’il y a du nouveau' : ''}${agent.nextRun ? `, prochain ${ago(agent.nextRun)}` : ''}`
    : '';
  const info =
    [scheduled, chained].filter(Boolean).join(' ; ').replace(/^après/, 'Après') || 'À la demande : onglet Lancer, ou tâche confiée par Hive';

  const save = () =>
    run(async () => {
      let next = watch;
      if (next) {
        try {
          next = { ...next, input: JSON.parse(watchInput || '{}') };
        } catch {
          throw new Error('Les paramètres de l’outil surveillé ne sont pas du JSON valide.');
        }
      }
      const result = await api.saveSettings(agent.id, { enabled, schedule: schedule.trim() || null, watch: next, after });
      setSaved(result);
      setWatchInput(JSON.stringify(result.watch?.input ?? {}));
    });

  return (
    <SettingRow id="agent-lancement" state={auto || chained ? 'ok' : 'neutre'} name="Lancement" info={info}>
      <label className="switch">
        <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
        <span className="switch-track" aria-hidden />
        <span>Lancer automatiquement, selon l’horaire</span>
      </label>
      <div className="row">
        <input
          className="mono wide-input"
          value={schedule}
          placeholder="Horaire cron, ex. 0 8 * * *"
          aria-label="Horaire (expression cron, heure de Paris)"
          onChange={(e) => setSchedule(e.target.value)}
        />
        <select className="presets-select" value="" onChange={(e) => e.target.value && setSchedule(e.target.value)} aria-label="Exemples d’horaires">
          <option value="">Exemples…</option>
          {PRESETS.map(([label, value]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </div>
      {schedule.trim() && (
        <p className="muted small">
          {preview && 'error' in preview ? (
            <span className="bad-text">{preview.error}</span>
          ) : (
            <>
              {describeCron(schedule)}
              {preview && 'next' in preview && preview.next.length > 0 && ` : ${preview.next.map((d) => dateTime(d)).join(', ')}`}
            </>
          )}
        </p>
      )}
      <WatchSettings
        agentId={agent.id}
        watch={watch}
        input={watchInput}
        unsaved={JSON.stringify(watch?.tool ?? null) !== JSON.stringify(saved.watch?.tool ?? null) || (!!saved.watch && watchInput !== JSON.stringify(saved.watch.input))}
        onChange={setWatch}
        onInput={setWatchInput}
      />
      <div className="field after-rules">
        <span>Lancé aussi après un autre agent</span>
        {after.map((rule, i) => (
          <div className="row" key={i}>
            <select
              value={rule.agent}
              onChange={(e) => setAfter(after.map((r, j) => (j === i ? { ...r, agent: e.target.value } : r)))}
              aria-label="Après l’agent"
            >
              {!others.some((a) => a.id === rule.agent) && <option value={rule.agent}>{rule.agent} (introuvable)</option>}
              {others.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
            <select
              value={rule.when}
              onChange={(e) => setAfter(after.map((r, j) => (j === i ? { ...r, when: e.target.value as AfterRule['when'] } : r)))}
              aria-label="Quand"
            >
              <option value="termine">quand il a terminé</option>
              <option value="erreur">quand il a échoué</option>
              <option value="toujours">dans les deux cas</option>
            </select>
            <button className="ghost" onClick={() => setAfter(after.filter((_, j) => j !== i))}>
              Retirer
            </button>
          </div>
        ))}
        <div className="row">
          <button onClick={() => setAfter([...after, { agent: others[0]!.id, when: 'termine' }])} disabled={others.length === 0}>
            Ajouter
          </button>
          <small className="muted">Il reçoit sa tâche habituelle et le résultat de l’autre ; ses consignes disent quoi en faire.</small>
        </div>
      </div>
      <div className="row">
        <button className="primary" onClick={save} disabled={busy}>
          Enregistrer
        </button>
        {feedback}
      </div>
    </SettingRow>
  );
}

/** La tâche des lancements automatiques (et de l'onglet Lancer quand on n'écrit rien). */
function TaskRow({ agent, onSaved }: { agent: AgentDetail; onSaved: () => void }) {
  const [task, setTask] = useState(agent.settings!.task);
  const { busy, run, feedback } = useSaver(onSaved);
  return (
    <SettingRow id="agent-tache" state="neutre" name="Tâche habituelle" info={agent.settings!.task || 'Aucune'}>
      <textarea rows={3} value={task} onChange={(e) => setTask(e.target.value)} aria-label="Tâche habituelle" />
      <div className="row">
        <button className="primary" onClick={() => run(() => api.saveSettings(agent.id, { task }))} disabled={busy || !task.trim()}>
          Enregistrer
        </button>
        {feedback ?? <span className="muted small">Celle des lancements automatiques, et de l’onglet Lancer quand tu n’écris rien.</span>}
      </div>
    </SettingRow>
  );
}

function ModelRow({ agent, models, onSaved }: { agent: AgentDetail; models: string[]; onSaved: () => void }) {
  const settings = agent.settings!;
  const [model, setModel] = useState(settings.model);
  const [effort, setEffort] = useState(settings.effort);
  const { busy, run, feedback } = useSaver(onSaved);
  return (
    <SettingRow id="agent-modele" state="neutre" name="Modèle" info={`${settings.model.replace('claude-', '')}, réflexion ${EFFORT_LABEL[settings.effort]}`}>
      <div className="row">
        <select value={model} onChange={(e) => setModel(e.target.value)} aria-label="Modèle">
          {[...new Set([...models, model])].map((m) => (
            <option key={m}>{m}</option>
          ))}
        </select>
        <select value={effort} onChange={(e) => setEffort(e.target.value as Settings['effort'])} aria-label="Effort (profondeur de réflexion)">
          {(Object.keys(EFFORT_LABEL) as Array<Settings['effort']>).map((e) => (
            <option key={e} value={e}>
              Réflexion {EFFORT_LABEL[e]}
            </option>
          ))}
        </select>
        <button className="primary" onClick={() => run(() => api.saveSettings(agent.id, { model, effort }))} disabled={busy}>
          Enregistrer
        </button>
        {feedback}
      </div>
    </SettingRow>
  );
}

/** Le plafond de dépenses du mois, face à ce que l'agent a déjà coûté. */
function BudgetRow({ agent, onSaved }: { agent: AgentDetail; onSaved: () => void }) {
  const budget = agent.settings!.monthlyBudget;
  const spent = agent.spentMonth ?? 0;
  const [value, setValue] = useState(budget?.toString() ?? '');
  const { busy, run, feedback } = useSaver(onSaved);
  const state = budget !== null && spent >= budget ? 'bad' : budget !== null && spent >= budget * 0.8 ? 'honey' : 'neutre';
  const save = () =>
    run(async () => {
      const amount = value.trim() === '' ? null : Number(value.replace(',', '.'));
      if (amount !== null && !(amount > 0)) throw new Error('Un montant en dollars, plus grand que zéro (ou vide : sans plafond).');
      await api.saveSettings(agent.id, { monthlyBudget: amount });
    });
  return (
    <SettingRow
      id="agent-plafond"
      state={state}
      name="Plafond"
      info={budget !== null ? `${usd(spent)} sur ${usd(budget)} ce mois-ci` : `Sans plafond, ${usd(spent)} ce mois-ci`}
    >
      <div className="row">
        <input
          className="budget-input"
          inputMode="decimal"
          placeholder="Sans plafond"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          aria-label="Plafond mensuel en dollars"
        />
        <span className="muted">$ par mois</span>
        <button className="primary" onClick={save} disabled={busy}>
          Enregistrer
        </button>
        {feedback}
      </div>
      <p className="muted small">Au-delà, l’agent ne travaille plus jusqu’au 1er du mois, et tu es prévenu. Vide : sans plafond.</p>
    </SettingRow>
  );
}

/** Lancer l'agent de l'extérieur (un raccourci sur le téléphone, un formulaire, un autre service) : sa clé d'API. */
function HookRow({ agent }: { agent: AgentDetail }) {
  const { data, reload } = useData(() => api.hook(agent.id), [agent.id]);
  // La clé, montrée une seule fois, juste après sa création.
  const [key, setKey] = useState<string>();
  const [copied, setCopied] = useState<'adresse' | 'cle'>();
  const { busy, run, feedback } = useSaver(() => void reload());
  const hook = data?.hook ?? null;
  const url = `${location.origin}/hooks/${agent.id}`;
  const create = () =>
    run(async () => {
      setKey((await api.createHook(agent.id)).token);
      setCopied(undefined);
    }, 'Clé créée.');
  const remove = () =>
    run(async () => {
      await api.deleteHook(agent.id);
      setKey(undefined);
    }, 'Clé désactivée.');
  const copy = async (what: 'adresse' | 'cle', text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(what);
    } catch {
      // Presse-papiers refusé : le texte reste sélectionnable à la main.
    }
  };
  return (
    <SettingRow
      id="agent-adresse"
      state={hook ? 'ok' : 'neutre'}
      name="Appel externe"
      info={hook ? `Clé active, ${hook.lastUsedAt ? `utilisée ${ago(hook.lastUsedAt)}` : 'jamais utilisée'}` : 'Désactivé'}
    >
      <p className="muted small">
        Lance l’agent de l’extérieur (un raccourci sur ton téléphone, un formulaire, un autre service) : une requête POST à son adresse,
        avec sa clé dans l’en-tête <code>Authorization: Bearer</code>. Il reçoit sa tâche habituelle, et ce qui est envoyé (texte ou
        JSON) comme des données ; la réponse donne le numéro de l’exécution.
      </p>
      {(hook || key) && (
        <div className="row">
          <input className="mono wide-input" readOnly value={url} onFocus={(e) => e.target.select()} aria-label="Adresse" />
          <button onClick={() => copy('adresse', url)}>{copied === 'adresse' ? 'Copiée' : 'Copier l’adresse'}</button>
        </div>
      )}
      {key && (
        <>
          <div className="row">
            <input className="mono wide-input" readOnly value={key} onFocus={(e) => e.target.select()} aria-label="Clé d’API" />
            <button onClick={() => copy('cle', key)}>{copied === 'cle' ? 'Copiée' : 'Copier la clé'}</button>
          </div>
          <p className="muted small">La clé n’est affichée qu’une fois : garde-la comme un mot de passe.</p>
        </>
      )}
      <div className="row">
        <button className={hook ? '' : 'primary'} onClick={create} disabled={busy}>
          {hook ? 'Nouvelle clé' : 'Créer une clé'}
        </button>
        {hook && (
          <button className="ghost" onClick={remove} disabled={busy}>
            Désactiver
          </button>
        )}
        {feedback}
      </div>
      {hook && !key && <p className="muted small">Une nouvelle clé remplace l’ancienne, qui cesse de marcher.</p>}
    </SettingRow>
  );
}

/** Nom et description : ce que lit Hive pour décider de lui confier une tâche. */
function IdentityRow({ agent, onSaved }: { agent: AgentDetail; onSaved: () => void }) {
  const [name, setName] = useState(agent.name);
  const [description, setDescription] = useState(agent.description);
  const { busy, run, feedback } = useSaver(onSaved);
  return (
    <SettingRow id="agent-identite" state="neutre" name="Identité" info={agent.description}>
      <input value={name} onChange={(e) => setName(e.target.value)} aria-label="Nom" placeholder="Nom" />
      <textarea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} aria-label="Description" placeholder="Description" />
      <div className="row">
        <button
          className="primary"
          onClick={() => run(() => api.updateAgent(agent.id, { name, description }))}
          disabled={busy || !name.trim() || !description.trim()}
        >
          Enregistrer
        </button>
        {feedback ?? <span className="muted small">La description est ce que lit Hive pour décider de lui confier une tâche.</span>}
      </div>
    </SettingRow>
  );
}

const WATCH_OUTCOME: Record<WatchState['outcome'], string> = {
  reference: 'premier résultat gardé comme référence : l’agent sera lancé au prochain changement',
  rien: 'rien de nouveau',
  lance: 'du nouveau, l’agent a été lancé',
  occupe: 'du nouveau, mais l’agent travaillait déjà : réessayé à la prochaine échéance',
  plafond: 'du nouveau, mais l’agent a atteint son plafond de dépenses : gardé pour plus tard',
  erreur: 'l’outil a échoué',
};

/**
 * Seulement s'il y a du nouveau : à chaque échéance, Hive appelle lui-même un outil en lecture de l'agent (sans Claude,
 * donc sans coût) et ne lance l'agent que si le résultat a changé depuis la vérification précédente.
 */
function WatchSettings({
  agentId,
  watch,
  input,
  unsaved,
  onChange,
  onInput,
}: {
  agentId: string;
  watch: Settings['watch'];
  input: string;
  unsaved: boolean;
  onChange: (watch: Settings['watch']) => void;
  onInput: (input: string) => void;
}) {
  const { data, reload } = useData(() => api.watch(agentId), [agentId]);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string>();
  const tools = data?.tools ?? [];
  const tool = tools.find((t) => t.name === watch?.tool);
  const state = data?.state;
  let inputError: string | undefined;
  try {
    JSON.parse(input || '{}');
  } catch {
    inputError = 'Pas du JSON valide.';
  }

  async function check() {
    setChecking(true);
    setError(undefined);
    try {
      await api.checkWatch(agentId);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    setChecking(false);
    reload();
  }

  return (
    <div className="field">
      <label className="switch">
        <input
          type="checkbox"
          checked={!!watch}
          disabled={!watch && tools.length === 0}
          onChange={(e) => onChange(e.target.checked ? { tool: tools[0]!.name, input: {} } : null)}
        />
        <span className="switch-track" aria-hidden />
        <span>
          Seulement s’il y a du nouveau
          <small>
            {tools.length === 0 && !watch
              ? 'Active d’abord un outil en lecture dans l’onglet Outils (ex. Runalyze) : Hive l’appellera à chaque échéance.'
              : 'À chaque échéance, Hive appelle un outil lui-même (sans Claude, donc sans coût) et ne lance l’agent que si le résultat a changé.'}
          </small>
        </span>
      </label>
      {watch && (
        <div className="setup watch">
          <label className="field">
            <span>Outil à surveiller</span>
            <select value={watch.tool} onChange={(e) => onChange({ ...watch, tool: e.target.value })}>
              {!tool && <option value={watch.tool}>{watch.tool} (plus disponible)</option>}
              {tools.map((t) => (
                <option key={t.name} value={t.name}>
                  {t.name}
                </option>
              ))}
            </select>
            {tool && <small className="muted">{tool.description}</small>}
          </label>
          <label className="field">
            <span>Paramètres (JSON)</span>
            <input className="mono" value={input} placeholder="{}" onChange={(e) => onInput(e.target.value)} />
            {inputError ? (
              <small className="bad-text">{inputError}</small>
            ) : (
              tool &&
              tool.params.length > 0 && (
                <small className="muted">
                  Possibles : {tool.params.map((p) => p.name).join(', ')}. Préfère des paramètres qui renvoient les derniers éléments (ex.{' '}
                  <code>{'{"limit": 1}'}</code>), sans dates fixes.
                </small>
              )
            )}
          </label>
          <div className="watch-state">
            <span>
              {state ? (
                <>
                  Dernière vérification {ago(state.checkedAt)} : {WATCH_OUTCOME[state.outcome]}
                  {state.outcome === 'lance' && state.runId && (
                    <>
                      {' '}
                      (<a href={`#/runs/${state.runId}`}>exécution n°{state.runId}</a>)
                    </>
                  )}
                  {state.outcome === 'erreur' && state.message && <span className="bad-text"> : {state.message}</span>}.
                </>
              ) : (
                'Pas encore vérifié.'
              )}
            </span>
            <button onClick={check} disabled={checking || unsaved} title={unsaved ? 'Enregistre d’abord les réglages' : undefined}>
              {checking ? 'Vérification…' : 'Vérifier maintenant'}
            </button>
          </div>
          {unsaved && <small className="muted">Enregistre les réglages pour vérifier avec cet outil.</small>}
          <ErrorBox message={error} />
        </div>
      )}
    </div>
  );
}

/** Supprimer l'agent, après confirmation dans la page. Hive, l'agent du chat, ne se supprime pas. */
function DeleteAgent({ agent }: { agent: AgentDetail }) {
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string>();
  if (agent.id === 'hive') return null;

  async function remove() {
    try {
      await api.deleteAgent(agent.id);
      go('/');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <div className="field">
      {confirm ? (
        <>
          <span>
            Supprimer <strong>{agent.name}</strong> ? Son dossier, ses réglages, ses outils, son état et le ciblage des notes qui lui étaient
            destinées sont effacés. Ses exécutions restent dans l’Historique.
          </span>
          <div className="row">
            <button className="danger" onClick={remove}>
              Confirmer la suppression
            </button>
            <button className="ghost" onClick={() => setConfirm(false)}>
              Annuler
            </button>
          </div>
        </>
      ) : (
        <div className="row">
          <button className="ghost" onClick={() => setConfirm(true)}>
            Supprimer cet agent
          </button>
        </div>
      )}
      <ErrorBox message={error} />
    </div>
  );
}

function ToolsTab({ agent }: { agent: AgentDetail }) {
  const { data, error, reload } = useData(() => toolsApi.agentTools(agent.id), [agent.id]);
  const [chosen, setChosen] = useState<Record<string, Access>>();
  const [message, setMessage] = useState<string>();

  useEffect(() => {
    if (data) setChosen(Object.fromEntries(data.active.map((a) => [a.tool_key, a.access])));
  }, [data]);

  if (error) return <ErrorBox message={error} />;
  if (!data || !chosen) return <p className="muted">Chargement…</p>;

  const declaredNames = new Set(data.declared.map((t) => t.name));
  const dirty = JSON.stringify(Object.entries(chosen).sort()) !== JSON.stringify(data.active.map((a) => [a.tool_key, a.access]).sort());
  const toggle = (key: string, access: Access, on: boolean) =>
    setChosen((current) => {
      const next = { ...current };
      if (on) next[key] = access;
      else delete next[key];
      return next;
    });
  // Plusieurs outils d'un coup : un niveau pour l'activer (ou le régler), null pour le désactiver.
  const setMany = (changes: Array<[string, Access | null]>) =>
    setChosen((current) => {
      const next = { ...current };
      for (const [key, access] of changes) {
        if (access) next[key] = access;
        else delete next[key];
      }
      return next;
    });

  async function save() {
    try {
      await toolsApi.saveAgentTools(agent.id, Object.entries(chosen!).map(([key, access]) => ({ key, access })));
      setMessage('Enregistré. Pris en compte à la prochaine exécution.');
      reload();
    } catch (e) {
      setMessage(e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <section>
      <h2 className="section-title first">Dans le harnais</h2>
      <p className="muted intro">
        Déclarés dans son harnais (<code>harnais/{agent.harness}/harnais.ts</code>) : toujours disponibles. Leur niveau d’accès vient du code, et tu peux le
        changer ici.
      </p>
      <div className="source-list">
        <ul className="source-tool-list with-level" aria-label="Outils du harnais">
          {data.declared.map((tool) => {
            const key = `harnais:${tool.name}`;
            const changed = chosen[key] !== undefined;
            return (
              <li key={tool.name} className={changed ? 'on' : undefined}>
                <code>{tool.name}</code>
                <p title={tool.description}>{tool.description}</p>
                {changed && (
                  <span className="code-level">
                    Dans le code : <AccessBadge access={tool.access} />
                  </span>
                )}
                {tool.choices.length > 0 ? (
                  // Revenir au niveau du code efface le réglage.
                  <AccessSelect name={tool.name} value={chosen[key] ?? tool.access} choices={tool.choices} onChange={(a) => toggle(key, a, a !== tool.access)} />
                ) : (
                  <AccessBadge access="api" />
                )}
              </li>
            );
          })}
        </ul>
      </div>

      <div className="row between section-title">
        <h2>Ajoutés depuis l’interface</h2>
        <a href="#/outils/catalogue">Installer d’autres outils</a>
      </div>
      <p className="muted intro">
        Chaque outil activé ajoute sa description à chaque requête envoyée à Claude : n’active que ce dont l’agent a besoin.
      </p>
      <div className="source-list">
        {data.sources.map((source) => (
          <SourceGroup
            key={source.id}
            source={source}
            tools={source.tools.filter((tool) => !declaredNames.has(tool.name))}
            chosen={chosen}
            setMany={setMany}
          >
            {source.tools.filter((tool) => !declaredNames.has(tool.name)).map((tool) => {
              const inHarness = false;
              const access = chosen[tool.key];
              const on = access !== undefined;
              const description = inHarness ? 'Déjà déclaré dans le harnais.' : tool.description;
              return (
                <li key={tool.key} className={on ? 'on' : undefined}>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={on || inHarness}
                      disabled={inHarness || (!source.ready && !on)}
                      onChange={(e) => toggle(tool.key, tool.defaultAccess, e.target.checked)}
                    />
                    <code>{tool.name}</code>
                  </label>
                  <p title={description}>{description}</p>
                  {on && !inHarness && tool.choices.length > 0 ? (
                    <AccessSelect name={tool.name} value={access} choices={tool.choices} onChange={(a) => toggle(tool.key, a, true)} />
                  ) : (
                    // Pas encore activé (ou exécuté par l'API) : le niveau qu'il aura.
                    <AccessBadge access={tool.choices.length > 0 ? tool.defaultAccess : 'api'} />
                  )}
                </li>
              );
            })}
          </SourceGroup>
        ))}
      </div>
      <div className="save-bar">
        <button className="primary" onClick={save} disabled={!dirty}>
          Enregistrer les outils
        </button>
        {message && <span className="muted">{message}</span>}
      </div>
    </section>
  );
}

const ACCESS_OPTIONS: Record<Access, string> = {
  lecture: 'Lecture : exécuté, même en simulation',
  ecriture: 'Écriture : exécuté, sauf en simulation',
  validation: 'Avec ton accord',
};

function AccessSelect({ name, value, choices, onChange }: { name: string; value: Access; choices: Access[]; onChange: (access: Access) => void }) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value as Access)} aria-label={`Accès de ${name}`}>
      {choices.map((choice) => (
        <option key={choice} value={choice}>
          {ACCESS_OPTIONS[choice]}
        </option>
      ))}
    </select>
  );
}

/**
 * Une source d'outils, repliée par défaut, sur une ligne : combien sont activés, son état, tout activer ou désactiver,
 * et le niveau de ceux qui sont activés. Ses outils (children, une ligne chacun) n'apparaissent qu'une fois dépliée.
 */
function SourceGroup({
  source,
  tools,
  chosen,
  setMany,
  children,
}: {
  source: ToolSource;
  /** Ses outils qui ne sont pas déjà dans le harnais. */
  tools: SourceTool[];
  chosen: Record<string, Access>;
  setMany: (changes: Array<[string, Access | null]>) => void;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const active = tools.filter((tool) => chosen[tool.key] !== undefined);
  const all = tools.length > 0 && active.length === tools.length;
  // Le niveau commun ne concerne que les activés qui en ont un (pas ceux exécutés par l'API), et seulement les
  // niveaux possibles pour chacun d'eux.
  const adjustable = active.filter((tool) => tool.choices.length > 0);
  const levels = (Object.keys(ACCESS_OPTIONS) as Access[]).filter((level) => adjustable.every((tool) => tool.choices.includes(level)));
  const inUse = new Set(adjustable.map((tool) => chosen[tool.key]));
  const common = inUse.size === 1 ? [...inUse][0]! : '';
  const state = source.ready ? 'ok' : source.error ? 'bad' : 'honey';
  // Une source prête dit dans quel état elle est (ex. Google Drive : compte connecté, dossier autorisé).
  const info = source.ready ? source.message : source.error ? 'En erreur' : (source.message ?? 'À configurer');
  const bodyId = `outils-${source.id}`;

  return (
    <div className={`source-row${open ? ' open' : ''}`}>
      <div className="tool-group-head">
        <button type="button" className="tool-group-toggle" aria-expanded={open} aria-controls={bodyId} onClick={() => setOpen(!open)}>
          <span className="source-chevron" aria-hidden />
          <span className="source-name">{source.name}</span>
          <span className="source-count">
            {tools.length === 0
              ? source.tools.length === 0
                ? 'aucun outil'
                : 'déjà dans le harnais'
              : `${active.length} / ${tools.length} activé${active.length > 1 ? 's' : ''}`}
          </span>
          {info && <span className={`source-info ${state}`}>{info}</span>}
        </button>
        {tools.length > 0 && (
          <>
            <label className="check small">
              <input
                type="checkbox"
                checked={all}
                ref={(input) => {
                  if (input) input.indeterminate = active.length > 0 && !all;
                }}
                // Une source pas prête : on peut seulement désactiver ses outils, comme outil par outil.
                disabled={!source.ready && active.length === 0}
                onChange={(e) =>
                  setMany(tools.map((tool) => [tool.key, e.target.checked && source.ready ? (chosen[tool.key] ?? tool.defaultAccess) : null]))
                }
              />
              Tout activer
            </label>
          </>
        )}
        {/* Pas de niveau commun pour une source dont aucun outil n'a de niveau (Web : exécuté par l'API). */}
        {tools.some((tool) => tool.choices.length > 0) && (
          <>
            <select
              value={common}
              disabled={adjustable.length === 0 || levels.length === 0}
              onChange={(e) => setMany(adjustable.map((tool) => [tool.key, e.target.value as Access]))}
              aria-label={`Niveau de tous les outils activés de ${source.name}`}
            >
              {common === '' && (
                <option value="" disabled>
                  {adjustable.length === 0 ? 'Niveau pour tous' : 'Niveaux différents'}
                </option>
              )}
              {levels.map((level) => (
                <option key={level} value={level}>
                  {ACCESS_OPTIONS[level]}
                </option>
              ))}
            </select>
          </>
        )}
      </div>
      {open && (
        <div className="source-body" id={bodyId}>
          {tools.length === 0 ? (
            <p className="muted small">{source.tools.length === 0 ? 'Cette source ne propose aucun outil pour l’instant.' : 'Tous ses outils sont déjà dans le harnais.'}</p>
          ) : (
            <ul className="source-tool-list" aria-label={`Outils de ${source.name}`}>
              {children}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

function StateTab({ agent }: { agent: AgentDetail }) {
  if (agent.state.length === 0)
    return (
      <p className="muted">
        Aucun état enregistré. Un harnais peut en garder avec <code>ctx.state.set('clé', valeur)</code> (ex. le dernier mail traité).
      </p>
    );
  return (
    <div className="table-wrap">
      <table className="table">
        <thead>
          <tr>
            <th>Clé</th>
            <th>Valeur</th>
            <th>Mis à jour</th>
          </tr>
        </thead>
        <tbody>
          {agent.state.map((s) => (
            <tr key={s.key}>
              <td className="mono">{s.key}</td>
              <td className="mono">{JSON.stringify(s.value)}</td>
              <td>{ago(s.updated_at)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
