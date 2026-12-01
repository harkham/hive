// Page d'un agent : le lancer, voir ses exécutions, régler sa planification, lire et modifier son harnais.
import { useEffect, useState } from 'react';
import { api, type AgentDetail, type Overview, type Settings } from '../api';
import {
  AccessBadge,
  ago,
  Code,
  dateTime,
  duration,
  ErrorBox,
  Fold,
  go,
  Json,
  languageOf,
  StatusBadge,
  usd,
  useData,
} from '../lib';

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
      <header className="page-head">
        <div>
          <a className="crumb" href="#/">
            ← Agents
          </a>
          <h1>{agent.name}</h1>
          <p className="muted">{agent.description}</p>
        </div>
      </header>

      {agent.error && (
        <div className="error-box">
          <strong>Cet agent ne se charge pas.</strong> Corrige <code>agents/{agent.id}/agent.ts</code> :
          <pre>{agent.error}</pre>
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
      {tab === 'reglages' && !agent.error && <SettingsTab agent={agent} models={overview?.models ?? []} onSaved={reload} />}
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
      <section className="panel">
        <label className="field">
          <span>Tâche</span>
          <textarea
            rows={3}
            value={task}
            onChange={(e) => setTask(e.target.value)}
            placeholder={`Vide = tâche par défaut : ${agent.settings?.task}`}
            onKeyDown={(e) => (e.metaKey || e.ctrlKey) && e.key === 'Enter' && launch()}
          />
        </label>
        <div className="row">
          <label className="check" title="Les outils d'écriture et à valider ne sont pas exécutés : Claude reçoit « [simulation] ».">
            <input type="checkbox" checked={dryRun} onChange={(e) => setDryRun(e.target.checked)} /> Simulation (aucune écriture)
          </label>
          <button className="primary" onClick={launch}>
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

export function RunsTable({ runs, showAgent }: { runs: import('../api').Run[]; showAgent?: boolean }) {
  if (runs.length === 0) return <p className="muted">Aucune exécution pour l’instant.</p>;
  return (
    <div className="table-wrap">
      <table className="table">
        <thead>
          <tr>
            <th>N°</th>
            {showAgent && <th>Agent</th>}
            <th>Statut</th>
            <th>Tâche</th>
            <th>Déclencheur</th>
            <th>Début</th>
            <th>Durée</th>
            <th className="num">Coût</th>
          </tr>
        </thead>
        <tbody>
          {runs.map((run) => (
            <tr key={run.id} onClick={() => go(`/runs/${run.id}`)} className="clickable">
              <td className="mono">{run.id}</td>
              {showAgent && <td>{run.agent_id}</td>}
              <td>
                <StatusBadge status={run.status} />
                {run.dry_run ? <span className="badge muted">simulation</span> : null}
              </td>
              <td className="ellipsis" title={run.task}>
                {run.task}
              </td>
              <td>{run.trigger}</td>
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
  const [file, setFile] = useState(agent.files[0] ?? 'agent.ts');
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
          avec les arguments <code>{agent.id} "une tâche"</code>. Pose un point d’arrêt dans <code>agents/{agent.id}/agent.ts</code>.
          {!data?.editable && ' Ici, le code est en lecture seule : il vient du dépôt, modifie-le sur ton Mac puis redéploie.'}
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

function SettingsTab({ agent, models, onSaved }: { agent: AgentDetail; models: string[]; onSaved: () => void }) {
  const [form, setForm] = useState<Settings>(agent.settings!);
  const [preview, setPreview] = useState<{ next: string[] } | { error: string }>();
  const [message, setMessage] = useState<string>();
  const set = (patch: Partial<Settings>) => setForm((f) => ({ ...f, ...patch }));

  useEffect(() => {
    if (!form.schedule) return setPreview(undefined);
    const timer = setTimeout(() => api.previewSchedule(form.schedule!).then(setPreview), 300);
    return () => clearTimeout(timer);
  }, [form.schedule]);

  async function save() {
    try {
      setForm(await api.saveSettings(agent.id, form));
      setMessage('Réglages enregistrés.');
      onSaved();
    } catch (e) {
      setMessage(e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <section className="panel form">
      <h2>Déclencheur</h2>
      <label className="check">
        <input type="checkbox" checked={form.enabled} onChange={(e) => set({ enabled: e.target.checked })} /> Planification active
      </label>
      <div className="field">
        <span>Quand (expression cron, fuseau Europe/Paris)</span>
        <div className="row">
          <input
            className="mono"
            value={form.schedule ?? ''}
            placeholder="ex. 0 8 * * *"
            onChange={(e) => set({ schedule: e.target.value || null })}
          />
          <select value="" onChange={(e) => e.target.value && set({ schedule: e.target.value })}>
            <option value="">Exemples…</option>
            {PRESETS.map(([label, value]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </div>
        {preview && 'next' in preview && (
          <small className="muted">Prochaines : {preview.next.map((d) => dateTime(d)).join(' · ')}</small>
        )}
        {preview && 'error' in preview && <small className="bad-text">{preview.error}</small>}
      </div>
      <label className="field">
        <span>Tâche donnée lors d’une exécution planifiée (et par défaut)</span>
        <textarea rows={3} value={form.task} onChange={(e) => set({ task: e.target.value })} />
      </label>

      <h2>Modèle</h2>
      <div className="row">
        <label className="field">
          <span>Modèle</span>
          <select value={form.model} onChange={(e) => set({ model: e.target.value })}>
            {[...new Set([...models, form.model])].map((m) => (
              <option key={m}>{m}</option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Effort (profondeur de réflexion)</span>
          <select value={form.effort} onChange={(e) => set({ effort: e.target.value as Settings['effort'] })}>
            {['low', 'medium', 'high', 'xhigh', 'max'].map((m) => (
              <option key={m}>{m}</option>
            ))}
          </select>
        </label>
      </div>
      <div className="row">
        <button className="primary" onClick={save}>
          Enregistrer
        </button>
        {message && <span className="muted">{message}</span>}
      </div>
    </section>
  );
}

function ToolsTab({ agent }: { agent: AgentDetail }) {
  return (
    <section>
      <p className="muted">
        Outils déclarés dans <code>agents/{agent.id}/agent.ts</code>, tels que Claude les reçoit.
      </p>
      {agent.tools.map((tool) => (
        <div key={tool.name} className="panel tool">
          <div className="row between">
            <code className="tool-name">{tool.name}</code>
            <AccessBadge access={tool.access} />
          </div>
          <p>{tool.description}</p>
          <Fold summary="Paramètres (schéma JSON)">
            <Json value={tool.input_schema} />
          </Fold>
        </div>
      ))}
    </section>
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
