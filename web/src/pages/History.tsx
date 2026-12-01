import { api } from '../api';
import { ErrorBox, useData } from '../lib';
import { RunsTable } from './Agent';

export function HistoryPage() {
  const { data: runs, error } = useData(() => api.runs(undefined, 200), [], 4000);
  return (
    <>
      <header className="page-head hex-field">
        <div>
          <h1>Historique</h1>
          <p className="lead">Toutes les exécutions, de tous les agents. Clique sur une ligne pour voir son journal.</p>
        </div>
      </header>
      <ErrorBox message={error} />
      <RunsTable runs={runs ?? []} showAgent />
    </>
  );
}
