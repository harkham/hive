import { api } from './api';
import { useData, useRoute } from './lib';
import { AgentPage } from './pages/Agent';
import { AgentsPage } from './pages/Agents';
import { ApprovalsPage } from './pages/Approvals';
import { HistoryPage } from './pages/History';
import { NotesPage } from './pages/Notes';
import { RunPage } from './pages/Run';

export function App() {
  const route = useRoute();
  const { data: overview, reload } = useData(api.overview, [route.join('/')], 5000);
  const [section, param, sub] = route;

  const nav = [
    { href: '#/', label: 'Agents', active: !section || section === 'agents' },
    { href: '#/validations', label: 'À valider', active: section === 'validations', count: overview?.pendingApprovals },
    { href: '#/carnet', label: 'Carnet', active: section === 'carnet' },
    { href: '#/historique', label: 'Historique', active: section === 'historique' || section === 'runs' },
  ];

  let page;
  if (section === 'agents' && param) page = <AgentPage id={param} tab={sub} overview={overview} />;
  else if (section === 'runs' && param) page = <RunPage id={Number(param)} />;
  else if (section === 'validations') page = <ApprovalsPage onChange={reload} />;
  else if (section === 'carnet') page = <NotesPage />;
  else if (section === 'historique') page = <HistoryPage />;
  else page = <AgentsPage overview={overview} />;

  return (
    <div className="layout">
      <aside className="sidebar">
        <a className="brand" href="#/">
          <span className="brand-mark" aria-hidden>
            ◉◉
          </span>
          Hive
        </a>
        <nav>
          {nav.map((item) => (
            <a key={item.href} href={item.href} className={item.active ? 'active' : ''}>
              {item.label}
              {item.count ? <span className="count">{item.count}</span> : null}
            </a>
          ))}
        </nav>
        {overview && (
          <div className="sidebar-foot">
            <div>
              <span>Aujourd’hui</span>
              <strong>
                {overview.runsToday} exécution{overview.runsToday > 1 ? 's' : ''}
                {overview.errorsToday ? `, ${overview.errorsToday} en erreur` : ''}
              </strong>
            </div>
            <div>
              <span>Coût du mois</span>
              <strong>~{overview.costMonth.toFixed(2)} $</strong>
            </div>
          </div>
        )}
      </aside>
      <main className="main">{page}</main>
    </div>
  );
}
