import { useCallback, useEffect, useState } from 'react';
import { api, type AuthState } from './api';
import { ErrorBox, Icon, Logo, useData, useRoute, useTheme } from './lib';
import { AgentPage } from './pages/Agent';
import { AgentsPage } from './pages/Agents';
import { NewAgentPage } from './pages/NewAgent';
import { ApprovalsPage } from './pages/Approvals';
import { LoginPage } from './pages/Login';
import { ChatPage } from './pages/Chat';
import { HistoryPage } from './pages/History';
import { NotesPage } from './pages/Notes';
import { RunPage } from './pages/Run';
import { ScenarioPage, ScenariosPage } from './pages/Scenarios';
import { ScenarioRunPage } from './pages/ScenarioRun';
import { SettingsPage } from './pages/Settings';
import { ToolsPage } from './pages/Tools';

/** L'écran de connexion tant qu'il n'y a pas de session ; il revient dès qu'une requête la trouve fermée. */
export function App() {
  const [auth, setAuth] = useState<AuthState>();
  const [error, setError] = useState<string>();
  const check = useCallback(() => {
    api.authState().then(
      (state) => {
        setAuth(state);
        setError(undefined);
      },
      (e: Error) => setError(e.message),
    );
  }, []);
  useEffect(() => {
    check();
    const closed = () => setAuth((state) => (state ? { ...state, connecte: false } : state));
    window.addEventListener('hive:deconnecte', closed);
    return () => window.removeEventListener('hive:deconnecte', closed);
  }, [check]);

  if (!auth) {
    return error ? (
      <main className="login-screen">
        <ErrorBox message={`Hive ne répond pas : ${error}`} />
      </main>
    ) : null;
  }
  if (!auth.connecte) return <LoginPage state={auth} onConnected={check} />;
  return <Shell />;
}

function Shell() {
  const route = useRoute();
  const [theme, toggleTheme] = useTheme();
  const { data: overview, reload } = useData(api.overview, [route.join('/')], 5000);
  const [section, param, sub] = route;

  const nav = [
    { href: '#/chat', label: 'Chat', icon: 'chat', active: section === 'chat' },
    { href: '#/', label: 'Agents', icon: 'agents', active: !section || section === 'agents' || section === 'nouvel-agent' },
    { href: '#/scenarios', label: 'Scénarios', icon: 'flow', active: section === 'scenarios' || section === 'scenario-runs' },
    { href: '#/validations', label: 'À valider', icon: 'approve', active: section === 'validations', count: (overview?.pendingApprovals ?? 0) + (overview?.pendingQuestions ?? 0) },
    { href: '#/carnet', label: 'Carnet', icon: 'notes', active: section === 'carnet' },
    { href: '#/outils', label: 'Outils', icon: 'tools', active: section === 'outils' },
    { href: '#/historique', label: 'Historique', icon: 'history', active: section === 'historique' || section === 'runs' },
    { href: '#/reglages', label: 'Réglages', icon: 'settings', active: section === 'reglages', alert: overview?.apiKey === 'aucune' },
  ] as const;

  let page;
  if (section === 'agents' && param) page = <AgentPage id={param} tab={sub} overview={overview} />;
  else if (section === 'nouvel-agent') page = <NewAgentPage />;
  else if (section === 'runs' && param) page = <RunPage id={Number(param)} />;
  else if (section === 'scenarios' && param === 'nouveau') page = <ScenarioPage />;
  else if (section === 'scenarios' && param) page = <ScenarioPage id={Number(param)} />;
  else if (section === 'scenarios') page = <ScenariosPage />;
  else if (section === 'scenario-runs' && param) page = <ScenarioRunPage id={Number(param)} />;
  else if (section === 'validations') page = <ApprovalsPage onChange={reload} />;
  else if (section === 'carnet') page = <NotesPage />;
  // #/chat/rapport/<n°> : une nouvelle conversation à propos du rapport d'une exécution (« Discuter »).
  else if (section === 'chat' && param === 'rapport' && sub) page = <ChatPage aboutRunId={Number(sub)} overview={overview} />;
  else if (section === 'chat') page = <ChatPage id={param ? Number(param) : undefined} overview={overview} />;
  else if (section === 'outils') page = <ToolsPage param={param} message={sub} />;
  else if (section === 'historique') page = <HistoryPage />;
  else if (section === 'reglages') page = <SettingsPage onChange={reload} />;
  else page = <AgentsPage overview={overview} />;

  return (
    <div className="layout">
      <aside className="sidebar">
        <a className="brand" href="#/" aria-label="Hive, accueil">
          <Logo />
          <span>Hive</span>
        </a>
        <nav aria-label="Navigation principale">
          {nav.map((item) => (
            <a key={item.href} href={item.href} className={item.active ? 'active' : ''} aria-current={item.active ? 'page' : undefined}>
              <Icon name={item.icon} />
              <span className="nav-label">{item.label}</span>
              {'alert' in item && item.alert ? <span className="dot" aria-label="À compléter" /> : null}
              {'count' in item && item.count ? (
                <span className="count" aria-label={`${item.count} en attente`}>
                  {item.count}
                </span>
              ) : null}
            </a>
          ))}
        </nav>
        <div className="sidebar-foot">
          {overview && (
            <dl className="ledger">
              <div>
                <dt>Aujourd’hui</dt>
                <dd>
                  {overview.runsToday} exécution{overview.runsToday > 1 ? 's' : ''}
                  {overview.errorsToday ? <span className="bad-text">, {overview.errorsToday} en erreur</span> : null}
                </dd>
              </div>
              <div>
                <dt>Ce mois-ci</dt>
                <dd>{overview.costMonth.toFixed(2)} $ estimés</dd>
              </div>
            </dl>
          )}
          <button className="ghost theme-toggle" onClick={toggleTheme}>
            <Icon name={theme === 'dark' ? 'sun' : 'moon'} />
            {theme === 'dark' ? 'Thème clair' : 'Thème sombre'}
          </button>
        </div>
      </aside>
      <main className="main">{page}</main>
    </div>
  );
}
