import { api } from '../api';
import { ErrorBox, useData } from '../lib';
import { RunsTable } from './Agent';

export function HistoryPage() {
  const { data: runs, error } = useData(() => api.runs(undefined, 200), [], 4000);
  return (
    <>
      <header className="page-head">
        <div>
          <h1>Historique</h1>
          <p className="muted">Toutes les exécutions, tous agents confondus.</p>
        </div>
      </header>
      <ErrorBox message={error} />
      <RunsTable runs={runs ?? []} showAgent />
    </>
  );
}
