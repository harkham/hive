import { Fragment, useCallback, useEffect, useState } from 'react';
import { api, type AuthState } from './api';
import { ErrorBox, Icon, Logo, NotificationBell, useData, useRoute } from './lib';
import { AgentPage } from './pages/Agent';
import { AgentsPage } from './pages/Agents';
import { NewAgentPage } from './pages/NewAgent';
import { ApprovalsPage } from './pages/Approvals';
import { LoginPage } from './pages/Login';
import { ChatPage } from './pages/Chat';
import { CostsPage } from './pages/Costs';
import { DevPage } from './pages/Dev';
import { DevProjetPage } from './pages/DevProjet';
import { HistoryPage } from './pages/History';
import { NotesPage } from './pages/Notes';
import { NotificationsPage } from './pages/Notifications';
import { SharedFilesPage } from './pages/SharedFiles';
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
  const { data: overview, reload } = useData(api.overview, [route.join('/')], 5000);
  const [section, param, sub] = route;

  // Trois groupes : le travail (ce que tu lances et ce qui t'attend), ce que tes agents utilisent, le suivi et les réglages.
  const nav = [
    { href: '#/chat', label: 'Chat', icon: 'chat', active: section === 'chat' },
    { href: '#/', label: 'Agents', icon: 'agents', active: !section || section === 'agents' || section === 'nouvel-agent' },
    { href: '#/scenarios', label: 'Scénarios', icon: 'flow', active: section === 'scenarios' || section === 'scenario-runs' },
    { href: '#/validations', label: 'À valider', icon: 'approve', active: section === 'validations', count: (overview?.pendingApprovals ?? 0) + (overview?.pendingQuestions ?? 0) },
    { href: '#/carnet', label: 'Carnet', icon: 'notes', active: section === 'carnet' },
    { href: '#/outils', label: 'Outils', icon: 'tools', active: section === 'outils' },
    { href: '#/dev', label: 'Développement', icon: 'code', active: section === 'dev' },
    { href: '#/notifications', label: 'Notifications', icon: 'bell', active: section === 'notifications', count: overview?.unreadNotifications ?? 0, countLabel: 'non lues' },
    { href: '#/historique', label: 'Historique', icon: 'history', active: section === 'historique' || section === 'runs' },
    { href: '#/reglages', label: 'Réglages', icon: 'settings', active: section === 'reglages', alert: overview?.apiKey === 'aucune' },
  ] as const;
  const groups = [nav.slice(0, 4), nav.slice(4, 7), nav.slice(7)];
  // Téléphone : les quatre premières en bas de l'écran, le reste derrière « Plus ».
  const primary = nav.slice(0, 4);
  const more = nav.slice(4);
  const [moreOpen, setMoreOpen] = useState(false);
  useEffect(() => setMoreOpen(false), [route.join('/')]);
  useEffect(() => {
    if (!moreOpen) return;
    const close = (e: KeyboardEvent) => e.key === 'Escape' && setMoreOpen(false);
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [moreOpen]);
  const moreAlert = more.some((item) => 'alert' in item && item.alert);

  let page;
  if (section === 'agents' && param) page = <AgentPage id={param} tab={sub} overview={overview} />;
  else if (section === 'nouvel-agent') page = <NewAgentPage />;
  else if (section === 'runs' && param) page = <RunPage id={Number(param)} />;
  else if (section === 'scenarios' && param === 'nouveau') page = <ScenarioPage />;
  else if (section === 'scenarios' && param) page = <ScenarioPage id={Number(param)} />;
  else if (section === 'scenarios') page = <ScenariosPage />;
  else if (section === 'scenario-runs' && param) page = <ScenarioRunPage id={Number(param)} />;
  else if (section === 'validations') page = <ApprovalsPage onChange={reload} />;
  else if (section === 'carnet' && param === 'fichiers') page = <SharedFilesPage />;
  else if (section === 'carnet') page = <NotesPage />;
  // #/chat/rapport/<n°> : une nouvelle conversation à propos du rapport d'une exécution (« Discuter »).
  else if (section === 'chat' && param === 'rapport' && sub) page = <ChatPage aboutRunId={Number(sub)} overview={overview} />;
  else if (section === 'chat') page = <ChatPage id={param ? Number(param) : undefined} overview={overview} />;
  else if (section === 'outils') page = <ToolsPage param={param} message={sub} />;
  else if (section === 'dev' && param) page = <DevProjetPage key={param} id={param} onglet={sub} models={overview?.models ?? []} />;
  else if (section === 'dev') page = <DevPage />;
  else if (section === 'historique') page = <HistoryPage />;
  else if (section === 'couts') page = <CostsPage />;
  else if (section === 'reglages') page = <SettingsPage onChange={reload} />;
  else if (section === 'notifications') page = <NotificationsPage onSeen={reload} />;
  else page = <AgentsPage overview={overview} />;

  return (
    <div className="layout">
      <aside className="sidebar">
        <a className="brand" href="#/" aria-label="Hive, accueil">
          <Logo />
          <span>Hive</span>
        </a>
        <nav aria-label="Navigation principale">
          {groups.map((group, g) => (
            <Fragment key={g}>
              {g > 0 && <span className="nav-sep" aria-hidden />}
              {group.map((item) => (
                <a key={item.href} href={item.href} className={item.active ? 'active' : ''} aria-current={item.active ? 'page' : undefined}>
                  <Icon name={item.icon} />
                  <span className="nav-label">{item.label}</span>
                  {'alert' in item && item.alert ? <span className="dot" aria-label="À compléter" /> : null}
                  {'count' in item && item.count ? (
                    <span className="count" aria-label={`${item.count} ${'countLabel' in item ? item.countLabel : 'en attente'}`}>
                      {item.count}
                    </span>
                  ) : null}
                </a>
              ))}
            </Fragment>
          ))}
        </nav>
        <div className="sidebar-foot">
          {/* La journée et le mois en deux cases : toute la case mène à l'Historique ou aux Dépenses. */}
          {overview && (
            <div className="ledger">
              <a href="#/historique" title="Les exécutions, dans l’Historique">
                <span className="ledger-label">Aujourd’hui</span>
                <span className="ledger-value">
                  <strong>{overview.runsToday}</strong> exécution{overview.runsToday > 1 ? 's' : ''}
                </span>
                {overview.errorsToday ? (
                  <span className="ledger-alert">
                    <span className="sr-only">, </span>
                    {overview.errorsToday} en erreur
                  </span>
                ) : null}
              </a>
              <a href="#/couts" title="Les dépenses de chaque agent">
                <span className="ledger-label">Ce mois-ci</span>
                <span className="ledger-value">
                  <strong>{overview.costMonth.toFixed(2)} $</strong> estimés
                </span>
              </a>
            </div>
          )}
        </div>
      </aside>
      {/* Téléphone : une barre fine en haut, avec la cloche. Pas sur le Chat, qui a déjà la sienne (la cloche y est). */}
      {section !== 'chat' && (
        <header className="topbar">
          <a className="brand" href="#/" aria-label="Hive, accueil">
            <Logo size={22} />
            <span>Hive</span>
          </a>
          <NotificationBell count={overview?.unreadNotifications ?? 0} active={section === 'notifications'} />
        </header>
      )}
      <main className="main">{page}</main>

      {/* Téléphone : la navigation sous le pouce. */}
      <nav className="tabbar" aria-label="Navigation principale">
        {primary.map((item) => (
          <a key={item.href} href={item.href} className={item.active ? 'tab active' : 'tab'} aria-current={item.active ? 'page' : undefined}>
            <span className="tab-icon">
              <Icon name={item.icon} size={22} />
              {'count' in item && item.count ? (
                <span className="tab-count" aria-label={`${item.count} en attente`}>
                  {item.count}
                </span>
              ) : null}
            </span>
            <span className="tab-label">{item.label}</span>
          </a>
        ))}
        <button
          type="button"
          className={more.some((item) => item.active) || moreOpen ? 'tab active' : 'tab'}
          aria-expanded={moreOpen}
          aria-controls="menu-plus"
          onClick={() => setMoreOpen(!moreOpen)}
        >
          <span className="tab-icon">
            <Icon name="menu" size={22} />
            {moreAlert && <span className="tab-dot" aria-label="Un réglage à compléter" />}
          </span>
          <span className="tab-label">Plus</span>
        </button>
      </nav>
      {moreOpen && (
        <>
          <div className="sheet-backdrop" onClick={() => setMoreOpen(false)} aria-hidden />
          <div className="sheet" id="menu-plus" role="dialog" aria-label="Plus">
            {more.map((item) => (
              <a
                key={item.href}
                href={item.href}
                className={item.active ? 'sheet-link active' : 'sheet-link'}
                aria-current={item.active ? 'page' : undefined}
                onClick={() => setMoreOpen(false)}
              >
                <Icon name={item.icon} />
                <span>{item.label}</span>
                {'alert' in item && item.alert ? <span className="dot" aria-label="À compléter" /> : null}
                {'count' in item && item.count ? (
                  <span className="count" aria-label={`${item.count} ${'countLabel' in item ? item.countLabel : 'en attente'}`}>
                    {item.count}
                  </span>
                ) : null}
              </a>
            ))}
            <div className="sheet-foot">
              {overview && (
                <span className="muted small">
                  Aujourd’hui{' '}
                  <a href="#/historique" onClick={() => setMoreOpen(false)}>
                    {overview.runsToday} exécution{overview.runsToday > 1 ? 's' : ''}
                    {overview.errorsToday ? <span className="bad-text">, {overview.errorsToday} en erreur</span> : null}
                  </a>
                  , ce mois-ci{' '}
                  <a href="#/couts" onClick={() => setMoreOpen(false)}>
                    {overview.costMonth.toFixed(2)} $
                  </a>
                </span>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
