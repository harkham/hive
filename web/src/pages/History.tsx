import { useState } from 'react';
import { api } from '../api';
import { ErrorBox, STATUS, TRIGGER_LABEL, useData } from '../lib';
import { RunsTable } from './Agent';

export function HistoryPage() {
  const { data: runs, error } = useData(() => api.runs(undefined, 200), [], 4000);
  const { data: agents } = useData(api.agents, []);
  const [agent, setAgent] = useState('');
  const [status, setStatus] = useState('');
  const [trigger, setTrigger] = useState('');
  const all = runs ?? [];
  const shown = all.filter((r) => (!agent || r.agent_id === agent) && (!status || r.status === status) && (!trigger || r.trigger === trigger));
  const agentName = (id: string) => agents?.find((a) => a.id === id)?.name ?? id;
  // Seulement les valeurs présentes dans l'historique : pas de filtre qui ne trouverait rien.
  const present = (key: 'agent_id' | 'status' | 'trigger') => [...new Set(all.map((r) => r[key]))];
  return (
    <>
      <header className="page-head hex-field">
        <div>
          <h1>Historique</h1>
          <p className="lead">Toutes les exécutions, de tous les agents. Clique sur une ligne pour voir son journal.</p>
        </div>
      </header>
      <ErrorBox message={error} />
      {all.length > 0 && (
        <div className="browse-bar">
          <select value={agent} onChange={(e) => setAgent(e.target.value)} aria-label="Agent">
            <option value="">Tous les agents</option>
            {present('agent_id')
              .sort((a, b) => agentName(a).localeCompare(agentName(b)))
              .map((id) => (
                <option key={id} value={id}>
                  {agentName(id)}
                </option>
              ))}
          </select>
          <select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Statut">
            <option value="">Tous les statuts</option>
            {present('status').map((s) => (
              <option key={s} value={s}>
                {STATUS[s as keyof typeof STATUS]?.label ?? s}
              </option>
            ))}
          </select>
          <select value={trigger} onChange={(e) => setTrigger(e.target.value)} aria-label="Lancement">
            <option value="">Tous les lancements</option>
            {present('trigger').map((t) => (
              <option key={t} value={t}>
                {TRIGGER_LABEL[t] ?? t}
              </option>
            ))}
          </select>
          <span className="muted small result-count">
            {shown.length === all.length ? `${all.length} exécutions` : `${shown.length} sur ${all.length}`}
          </span>
        </div>
      )}
      <RunsTable
        runs={shown}
        showAgent
        agentName={agentName}
        {...(all.length > 0
          ? { emptyTitle: 'Aucune exécution ne correspond', empty: 'Change ou retire un filtre.' }
          : { empty: 'Les exécutions de tous tes agents arriveront ici.' })}
      />
    </>
  );
}
