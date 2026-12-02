// Outils : ce qui est installé (paquets intégrés, serveurs MCP), le catalogue pour en ajouter, et le coffre des secrets.
import { useEffect, useState } from 'react';
import {
  registryApi,
  toolsApi,
  type BrowseItem,
  type BrowseSort,
  type CatalogEntry,
  type GoogleStatus,
  type InstallField,
  type InstallRequest,
  type RegistrySync,
  type ToolSource,
} from '../api';
import { AccessBadge, ago, dateTime, EmptyState, ErrorBox, Fold, go, Icon, useData } from '../lib';
import { MailSetup } from './MailSetup';

const TABS = [
  ['installes', 'Installés'],
  ['catalogue', 'Catalogue'],
  ['coffre', 'Coffre'],
] as const;
type Tab = (typeof TABS)[number][0];

export function ToolsPage({ param, message }: { param?: string; message?: string }) {
  const tab: Tab = param === 'catalogue' || param === 'coffre' ? param : 'installes';
  const notice =
    param === 'google-ok'
      ? { ok: true, text: 'Google Drive est connecté.' }
      : param === 'mcp-ok'
        ? { ok: true, text: 'Le serveur MCP est connecté (OAuth).' }
        : param === 'google-erreur' || param === 'mcp-erreur'
          ? { ok: false, text: message ?? 'Échec de la connexion.' }
          : null;

  return (
    <>
      <header className="page-head hex-field">
        <div>
          <h1>Outils</h1>
          <p className="lead">
            Ce que tes agents peuvent utiliser. Installe une source ici, puis active ses outils agent par agent, dans l’onglet Outils de
            chaque agent.
          </p>
        </div>
      </header>
      {notice && (notice.ok ? <p className="success-box">{notice.text}</p> : <ErrorBox message={notice.text} />)}
      <div className="tabs" role="tablist">
        {TABS.map(([key, label]) => (
          <button
            key={key}
            role="tab"
            aria-selected={tab === key}
            className={tab === key ? 'active' : ''}
            onClick={() => go(`/outils${key === 'installes' ? '' : `/${key}`}`)}
          >
            {label}
          </button>
        ))}
      </div>
      {tab === 'installes' && <InstalledTab />}
      {tab === 'catalogue' && <CatalogTab />}
      {tab === 'coffre' && <VaultTab />}
    </>
  );
}

// ---- Installés : une ligne par source (état, nom, résumé, nombre d'outils), qu'on déplie pour la régler.
function InstalledTab() {
  const { data: sources, error, reload } = useData(toolsApi.sources, []);
  const all = sources ?? [];
  const integrated = all.filter((s) => s.kind === 'integre');
  const mcp = all.filter((s) => s.kind === 'mcp');
  const toolCount = all.reduce((n, s) => n + s.tools.length, 0);
  const toConfigure = all.filter((s) => !s.ready && !s.error).length;
  const failing = all.filter((s) => s.error).length;
  const attention = [toConfigure && `${toConfigure} à configurer`, failing && `${failing} en erreur`].filter(Boolean).join(', ');
  return (
    <>
      <ErrorBox message={error} />
      {sources && (
        <p className="source-summary">
          {plural(all.length, 'source')}, {plural(toolCount, 'outil')}.{attention && ` ${attention}.`}
        </p>
      )}
      <h2 className="section-title first">Intégrés à Hive</h2>
      <div className="source-list">
        {integrated.map((source) => (
          <SourceRow key={source.id} source={source} onChange={reload} />
        ))}
      </div>
      <h2 className="section-title">Serveurs MCP</h2>
      {sources && mcp.length === 0 ? (
        <EmptyState
          compact
          icon="tools"
          title="Aucun serveur installé"
          action={
            <a className="button" href="#/outils/catalogue">
              Parcourir le catalogue
            </a>
          }
        >
          Un serveur MCP donne de nouveaux outils à tes agents : un agenda, un budget, un dépôt de code…
        </EmptyState>
      ) : (
        <div className="source-list">
          {mcp.map((source) => (
            <SourceRow key={source.id} source={source} onChange={reload} />
          ))}
        </div>
      )}
    </>
  );
}

const plural = (n: number, word: string) => `${n} ${word}${n > 1 ? 's' : ''}`;
/** Le message utile d'une erreur de serveur MCP, souvent noyé dans du JSON (« Missing authentication token. »). */
const shortError = (error: string) => error.match(/"message"\s*:\s*"([^"]+)"/)?.[1] ?? error.split('\n')[0]!;

function SourceRow({ source, onChange }: { source: ToolSource; onChange: () => void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [confirmDelete, setConfirmDelete] = useState(false);

  async function act(action: () => Promise<unknown>) {
    setBusy(true);
    setError(undefined);
    try {
      await action();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    setBusy(false);
    onChange();
  }

  const state = source.error ? 'bad' : source.ready ? 'ok' : 'honey';
  const place = source.details ? (source.details.transport === 'http' ? 'Serveur distant' : 'Lancé sur ce serveur') : undefined;
  // Sur la ligne : ce qui compte maintenant (l'erreur, ce qu'il manque, l'état), sinon à quoi sert la source.
  const info = source.error
    ? shortError(source.error)
    : (source.message ?? (source.ready ? source.description || place : 'À configurer'));
  const bodyId = `source-${source.id}`;

  return (
    <div className={`source-row${open ? ' open' : ''}`}>
      <button type="button" className="source-row-head" aria-expanded={open} aria-controls={bodyId} onClick={() => setOpen(!open)}>
        <span className={`source-dot ${state}`} aria-hidden />
        <span className="source-name">{source.name}</span>
        <span className={`source-info ${state}`}>{info}</span>
        <span className="source-count">{plural(source.tools.length, 'outil')}</span>
        <span className="source-chevron" aria-hidden />
      </button>
      {open && (
        <div className="source-body" id={bodyId}>
          {source.description && info !== source.description && <p className="muted small">{source.description}</p>}
          {source.details && (
            <p className="source-target">
              <span className="muted">{place}</span>
              <code>{source.details.target}</code>
            </p>
          )}
          {source.error && <div className="error-box">{source.error}</div>}
          <ErrorBox message={error} />
          {source.id === 'google-drive' && <GoogleSetup onChange={onChange} />}
          {source.id === 'france-travail' && <FranceTravailSetup onChange={onChange} />}
          {source.id === 'mail' && <MailSetup onChange={onChange} />}
          {source.details?.oauth && <McpOAuth id={source.id} oauth={source.details.oauth} onChange={onChange} />}
          {source.tools.length > 0 && (
            <ul className="source-tool-list" aria-label={`Outils de ${source.name}`}>
              {source.tools.map((tool) => (
                <li key={tool.key}>
                  <code>{tool.name}</code>
                  <p title={tool.description}>{tool.description}</p>
                  <AccessBadge access={tool.choices.length > 0 ? tool.defaultAccess : 'api'} />
                </li>
              ))}
            </ul>
          )}
          {source.kind === 'mcp' && (
            <div className="row">
              <button disabled={busy} onClick={() => act(() => toolsApi.refresh(source.id))}>
                {busy ? 'Connexion…' : 'Se reconnecter'}
              </button>
              {confirmDelete ? (
                <>
                  <button className="danger" disabled={busy} onClick={() => act(() => toolsApi.remove(source.id))}>
                    Confirmer la suppression
                  </button>
                  <button className="ghost" onClick={() => setConfirmDelete(false)}>
                    Annuler
                  </button>
                </>
              ) : (
                <button className="ghost" onClick={() => setConfirmDelete(true)}>
                  Supprimer
                </button>
              )}
              {source.details?.toolsAt && <span className="muted small">Outils mis à jour {ago(source.details.toolsAt)}</span>}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function GoogleSetup({ onChange }: { onChange: () => void }) {
  const { data: status, reload } = useData(toolsApi.google, []);
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string>();
  const [copied, setCopied] = useState(false);
  if (!status) return null;

  async function saveClient() {
    try {
      await toolsApi.saveGoogleClient(clientId, clientSecret);
      setEditing(false);
      setClientId('');
      setClientSecret('');
      setError(undefined);
      reload();
      onChange();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  if (status.connected) {
    return (
      <>
        <div className="row">
          <span>
            Connecté au compte <strong>{status.account || 'Google'}</strong>
          </span>
          <button
            className="ghost"
            onClick={async () => {
              await toolsApi.disconnectGoogle();
              reload();
              onChange();
            }}
          >
            Déconnecter
          </button>
        </div>
        <GoogleFolder
          folder={status.folder}
          onChange={() => {
            reload();
            onChange();
          }}
        />
      </>
    );
  }

  return (
    <div className="setup">
      {(!status.configured || editing) && (
        <>
          <ol className="steps">
            <li>
              Dans la <a href="https://console.cloud.google.com/apis/library/drive.googleapis.com">console Google Cloud</a>, active l’API
              Google Drive pour un projet (crée-le si besoin).
            </li>
            <li>Écran de consentement OAuth : type « Externe », et ajoute ton adresse Gmail comme utilisateur test.</li>
            <li>
              Identifiants → Créer un ID client OAuth → Application Web, avec cette URI de redirection autorisée :
              <span className="copy-line">
                <code>{status.redirectUri}</code>
                <button
                  className="ghost"
                  onClick={() => {
                    void navigator.clipboard?.writeText(status.redirectUri);
                    setCopied(true);
                  }}
                >
                  {copied ? 'Copiée' : 'Copier'}
                </button>
              </span>
            </li>
            <li>Colle ici l’ID client et le code secret obtenus. Ils sont rangés dans le coffre.</li>
          </ol>
          <div className="row">
            <input placeholder="ID client" value={clientId} onChange={(e) => setClientId(e.target.value)} />
            <input placeholder="Code secret du client" type="password" value={clientSecret} onChange={(e) => setClientSecret(e.target.value)} />
            <button onClick={saveClient} disabled={!clientId || !clientSecret}>
              Enregistrer
            </button>
          </div>
          <ErrorBox message={error} />
        </>
      )}
      {status.configured && !editing && (
        <div className="row">
          <a className="button primary" href="/api/oauth/google/start">
            Connecter Google Drive
          </a>
          <button className="ghost" onClick={() => setEditing(true)}>
            Changer d’identifiant
          </button>
          <span className="muted small">Droits demandés : lire ton Drive, et créer des fichiers (Hive ne modifie que ceux qu’il a créés).</span>
        </div>
      )}
    </div>
  );
}

/** France Travail : l'identifiant et la clé de ton application francetravail.io (abonnée à l'API Offres d'emploi). */
function FranceTravailSetup({ onChange }: { onChange: () => void }) {
  const { data: status, reload } = useData(toolsApi.franceTravail, []);
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [editing, setEditing] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string }>();
  const [busy, setBusy] = useState(false);
  if (!status) return null;

  async function act(call: () => Promise<{ ok: boolean; message: string } | undefined>) {
    setBusy(true);
    try {
      setResult(await call());
    } catch (e) {
      setResult({ ok: false, message: e instanceof Error ? e.message : String(e) });
    }
    setBusy(false);
    reload();
    onChange();
  }

  if (status.configured && !editing) {
    return (
      <>
        <div className="row">
          <span>Application enregistrée.</span>
          <button disabled={busy} onClick={() => act(toolsApi.testFranceTravail)}>
            Tester la connexion
          </button>
          <button className="ghost" onClick={() => setEditing(true)}>
            Remplacer
          </button>
          <button className="ghost" disabled={busy} onClick={() => act(async () => (await toolsApi.forgetFranceTravail(), undefined))}>
            Oublier
          </button>
        </div>
        {result && <p className={result.ok ? 'notice' : 'error-box'}>{result.message}</p>}
      </>
    );
  }

  return (
    <>
      <p className="muted small">
        Sur{' '}
        <a href="https://francetravail.io/compte/applications" target="_blank" rel="noopener noreferrer">
          francetravail.io, Mes applications
        </a>
        , ouvre une application abonnée à l’API « Offres d’emploi », puis colle ici son identifiant client et sa clé secrète. Ils sont
        rangés dans le coffre.
      </p>
      <div className="row">
        <input placeholder="Identifiant client" value={clientId} onChange={(e) => setClientId(e.target.value)} />
        <input placeholder="Clé secrète" type="password" value={clientSecret} onChange={(e) => setClientSecret(e.target.value)} />
        <button
          disabled={busy || clientId.trim().length < 10 || clientSecret.trim().length < 10}
          onClick={() =>
            act(async () => {
              const saved = await toolsApi.saveFranceTravail(clientId, clientSecret);
              setClientId('');
              setClientSecret('');
              setEditing(false);
              return saved.test;
            })
          }
        >
          Enregistrer et tester
        </button>
        {editing && (
          <button className="ghost" onClick={() => setEditing(false)}>
            Annuler
          </button>
        )}
      </div>
      {result && <p className={result.ok ? 'notice' : 'error-box'}>{result.message}</p>}
    </>
  );
}

/**
 * Connexion OAuth d'un serveur MCP distant : l'application que donne le service (identifiant, secret), puis ton accord
 * sur sa page. Sans application, Hive tente de s'inscrire tout seul, si le service le permet.
 */
function McpOAuth({ id, oauth, onChange }: { id: string; oauth: NonNullable<NonNullable<ToolSource['details']>['oauth']>; onChange: () => void }) {
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  async function act(call: () => Promise<unknown>) {
    setBusy(true);
    setError(undefined);
    try {
      await call();
      onChange();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    setBusy(false);
  }

  return (
    <Fold summary={oauth.connected ? 'Connexion OAuth : connecté' : oauth.configured ? 'Connexion OAuth : à connecter' : 'Connexion OAuth'}>
      <p className="muted small">
        Pour un service qui demande ton autorisation (ex. Runalyze, menu MCP). S’il te demande une adresse de retour, donne-lui :{' '}
        <code>{oauth.redirectUri}</code>
      </p>
      {oauth.configured && (
        <p className="small">
          Application enregistrée : <code>{oauth.clientId}</code>
        </p>
      )}
      <div className="row">
        <input placeholder="Identifiant (client ID)" value={clientId} onChange={(e) => setClientId(e.target.value)} />
        <input placeholder="Secret (client secret)" type="password" value={clientSecret} onChange={(e) => setClientSecret(e.target.value)} />
        <button
          disabled={busy || !clientId.trim()}
          onClick={() =>
            act(async () => {
              await toolsApi.saveOAuthClient(id, clientId, clientSecret);
              setClientId('');
              setClientSecret('');
            })
          }
        >
          {oauth.configured ? 'Remplacer' : 'Enregistrer'}
        </button>
      </div>
      <div className="row">
        <button
          className="primary"
          disabled={busy}
          onClick={() =>
            act(async () => {
              const result = await toolsApi.startOAuth(id);
              if (result.url) window.location.href = result.url; // page d'accord du service, qui revient ensuite ici
            })
          }
        >
          {oauth.connected ? 'Reconnecter' : 'Connecter avec OAuth'}
        </button>
        {oauth.connected && (
          <button className="ghost" disabled={busy} onClick={() => act(() => toolsApi.disconnectOAuth(id))}>
            Déconnecter
          </button>
        )}
      </div>
      <ErrorBox message={error} />
    </Fold>
  );
}

/** Le dossier auquel les outils Drive sont limités : sans lui, les agents voient tout le Drive. */
function GoogleFolder({ folder, onChange }: { folder: GoogleStatus['folder']; onChange: () => void }) {
  const [link, setLink] = useState('');
  const [error, setError] = useState<string>();

  async function act(call: () => Promise<unknown>) {
    try {
      await call();
      setLink('');
      setError(undefined);
      onChange();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <>
      {folder ? (
        <div className="row">
          <span>
            Limité au dossier <strong>« {folder.name} »</strong> et à ses sous-dossiers.
          </span>
          <button className="ghost" onClick={() => act(toolsApi.clearGoogleFolder)}>
            Retirer la limite
          </button>
        </div>
      ) : (
        <>
          <p className="muted small">Les agents voient tout ton Drive. Pour les limiter à un dossier, colle son lien (copié depuis Drive) :</p>
          <div className="row">
            <input
              placeholder="https://drive.google.com/drive/folders/…"
              aria-label="Lien du dossier autorisé"
              value={link}
              onChange={(e) => setLink(e.target.value)}
            />
            <button onClick={() => act(() => toolsApi.setGoogleFolder(link))} disabled={!link.trim()}>
              Limiter à ce dossier
            </button>
          </div>
        </>
      )}
      <ErrorBox message={error} />
    </>
  );
}

// ---- Catalogue
function CatalogTab() {
  const { data: entries, error, reload } = useData(toolsApi.catalog, []);
  const [selected, setSelected] = useState<CatalogEntry | 'manuel'>();

  if (selected) {
    return (
      <InstallPanel
        entry={selected === 'manuel' ? undefined : selected}
        onCancel={() => setSelected(undefined)}
        onInstalled={() => {
          setSelected(undefined);
          reload();
          go('/outils');
        }}
      />
    );
  }

  return (
    <>
      <ErrorBox message={error} />
      <div className="row between section-title first">
        <h2>Sélection vérifiée</h2>
        <button className="ghost" onClick={() => setSelected('manuel')}>
          <Icon name="plus" size={16} />
          Ajouter un serveur à la main
        </button>
      </div>
      <div className="catalog">
        {entries?.map((entry) => (
          <CatalogRow key={entry.id} entry={entry} onInstall={() => (entry.kind === 'integre' ? go('/outils') : setSelected(entry))} />
        ))}
      </div>

      <RegistryBrowser onInstall={setSelected} />
    </>
  );
}

/**
 * Une ligne par serveur : nom, éditeur, description sur une ligne, popularité et bouton. Un clic sur le texte la déplie :
 * description complète, mode d'installation, date, lien vers la source. L'alerte « même paquet » reste sur la ligne.
 */
function CatalogRow({ entry, onInstall }: { entry: CatalogEntry | BrowseItem; onInstall: () => void }) {
  const [open, setOpen] = useState(false);
  const metrics = 'stars' in entry ? entry : null;
  const how = entry.kind === 'integre' ? 'Intégré à Hive' : entry.install?.transport === 'http' ? 'Serveur distant' : entry.install ? 'Paquet npm, lancé sur ce serveur' : null;
  const stars = metrics?.stars != null && (
    <span className="metric" title="Étoiles GitHub du dépôt">
      <Icon name="star" size={13} />
      {compact(metrics.stars)}
    </span>
  );
  const downloads = metrics?.downloads != null && (
    <span className="metric" title="Téléchargements npm sur les 7 derniers jours">
      <Icon name="download" size={13} />
      {compact(metrics.downloads)} / sem.
    </span>
  );
  const bodyId = `catalog-${entry.id}`;
  return (
    <div className={`catalog-row${open ? ' open' : ''}`}>
      <div className="catalog-line">
        <button type="button" className="catalog-toggle" aria-expanded={open} aria-controls={bodyId} onClick={() => setOpen(!open)}>
          <span className="source-chevron" aria-hidden />
          <span className="catalog-name">{entry.name}</span>
          <span className="catalog-by">par {entry.publisher}</span>
          <span className="catalog-desc">{entry.description}</span>
        </button>
        {metrics && metrics.samePackage > 0 && (
          <span className="badge bad" title="D’autres entrées du registre installent exactement le même paquet : vérifie qui est l’éditeur d’origine.">
            Même paquet chez {metrics.samePackage} autre{metrics.samePackage > 1 ? 's' : ''} éditeur{metrics.samePackage > 1 ? 's' : ''}
          </span>
        )}
        <span className="catalog-metric">{stars || downloads}</span>
        <div className="catalog-action">
          {entry.installed ? (
            <span className="badge ok">Installé</span>
          ) : entry.kind === 'integre' ? (
            <button onClick={onInstall}>Configurer</button>
          ) : entry.install ? (
            <button onClick={onInstall}>Installer</button>
          ) : entry.unsupported ? (
            // La raison est dans le détail de la ligne.
            <span className="muted small">Non installable</span>
          ) : null}
        </div>
      </div>
      {open && (
        <div className="catalog-details" id={bodyId}>
          <p>{entry.description}</p>
          <p className="catalog-meta">
            {!entry.verified && <span className="badge honey">Non vérifié par Hive</span>}
            <span>Éditeur : {entry.publisher}</span>
            {stars}
            {downloads}
            {how && <span>{how}</span>}
            {metrics?.publishedAt && <span title={dateTime(metrics.publishedAt)}>Publié {ago(metrics.publishedAt)}</span>}
            {entry.homepage && (
              <a href={entry.homepage} target="_blank" rel="noreferrer">
                Source <Icon name="external" size={13} />
              </a>
            )}
          </p>
          {entry.unsupported && <p className="muted small">{entry.unsupported}</p>}
        </div>
      )}
    </div>
  );
}

const compactNumber = new Intl.NumberFormat('fr-FR', { notation: 'compact', maximumFractionDigits: 1 });
const compact = (n: number) => compactNumber.format(n);

const SORTS: Array<[BrowseSort, string]> = [
  ['popularite', 'Popularité'],
  ['telechargements', 'Téléchargements npm'],
  ['recents', 'Les plus récents'],
  ['nom', 'Nom'],
];

/** Tout le registre officiel, depuis l'index local : recherche, tri, filtres, 50 entrées à la fois. */
function RegistryBrowser({ onInstall }: { onInstall: (entry: BrowseItem) => void }) {
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<BrowseSort>('popularite');
  const [kind, setKind] = useState('tous');
  const [items, setItems] = useState<BrowseItem[]>([]);
  const [total, setTotal] = useState(0);
  const [sync, setSync] = useState<RegistrySync>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();

  // La recherche part 300 ms après la dernière frappe.
  useEffect(() => {
    const timer = setTimeout(() => setQuery(q), 300);
    return () => clearTimeout(timer);
  }, [q]);

  async function load(offset: number) {
    setLoading(true);
    try {
      const data = await registryApi.browse({ q: query, sort, kind, offset });
      setItems((current) => (offset === 0 ? data.items : [...current, ...data.items]));
      setTotal(data.total);
      setSync(data.sync);
      setError(undefined);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    setLoading(false);
  }

  useEffect(() => {
    void load(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, sort, kind]);

  // Pendant une mise à jour de l'index : on suit l'avancement, puis on recharge la liste.
  useEffect(() => {
    if (!sync?.running) return;
    const timer = setInterval(async () => {
      const next = await registryApi.status();
      setSync(next);
      if (!next.running) void load(0);
    }, 3000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sync?.running]);

  const startSync = async () => setSync(await registryApi.sync());

  return (
    <>
      <div className="row between section-title">
        <h2>Tout le registre officiel MCP</h2>
        <span className="registry-status">
          {sync?.running ? (
            <span className="muted">
              {sync.phase === 'copie' ? `Mise à jour de l’index : ${compact(sync.seen)} serveurs copiés…` : 'Récupération de la popularité…'}
            </span>
          ) : sync?.lastSuccessAt ? (
            <>
              <span className="muted">Index du {dateTime(sync.lastSuccessAt)}</span>
              <button className="ghost" onClick={startSync}>
                Mettre à jour
              </button>
            </>
          ) : null}
        </span>
      </div>
      <p className="muted intro">
        Un annuaire ouvert : n’importe qui peut y publier. L’éditeur affiché est vérifié par le registre (domaine ou compte GitHub) : regarde-le
        avant d’installer. La popularité mesure le dépôt ou le paquet, pas forcément le serveur MCP lui-même.
      </p>
      {sync && !sync.starsAvailable && (
        <p className="hint">
          Pour trier aussi par étoiles GitHub, ajoute un jeton GitHub dans le <a href="#/outils/coffre">coffre</a> sous le nom{' '}
          <code>github.token</code> (un jeton « fine-grained » sans aucun droit suffit : il lit les dépôts publics). En attendant, la popularité
          repose sur les téléchargements npm.
        </p>
      )}
      {sync?.lastError && <ErrorBox message={`Dernière mise à jour en échec : ${sync.lastError}`} />}

      <div className="browse-bar">
        <label className="search-bar">
          <Icon name="search" />
          <input placeholder="Chercher par nom, description ou éditeur" value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
        <select value={sort} onChange={(e) => setSort(e.target.value as BrowseSort)} aria-label="Trier par">
          {SORTS.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        <select value={kind} onChange={(e) => setKind(e.target.value)} aria-label="Type">
          <option value="tous">Tous les installables</option>
          <option value="distant">Serveurs distants</option>
          <option value="npm">Paquets npm</option>
        </select>
      </div>
      <ErrorBox message={error} />

      {sync && sync.count === 0 && !sync.running ? (
        <div className="empty-state">
          <h2>L’index n’est pas encore construit</h2>
          <p>Hive copie le registre (environ 80 000 entrées) pour pouvoir le trier et le filtrer. Compte 2 à 3 minutes.</p>
          <button className="primary" onClick={startSync}>
            Construire l’index
          </button>
        </div>
      ) : (
        <>
          <p className="muted result-count">
            {compact(total)} serveur{total > 1 ? 's' : ''}
            {query ? ` pour « ${query} »` : ''}
          </p>
          {items.length > 0 && (
            <div className="catalog">
              {items.map((entry) => (
                <CatalogRow key={entry.id} entry={entry} onInstall={() => onInstall(entry)} />
              ))}
            </div>
          )}
          {items.length < total && (
            <div className="more">
              <button onClick={() => load(items.length)} disabled={loading}>
                {loading ? 'Chargement…' : `Afficher les 50 suivants (${compact(total - items.length)} restants)`}
              </button>
            </div>
          )}
        </>
      )}
    </>
  );
}

const slug = (text: string) =>
  (text.split('/').pop() ?? text)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 31) || 'serveur';

function InstallPanel({ entry, onCancel, onInstalled }: { entry?: CatalogEntry; onCancel: () => void; onInstalled: () => void }) {
  const spec = entry?.install;
  const [id, setId] = useState(slug(entry?.id ?? ''));
  const [name, setName] = useState(entry?.name ?? '');
  const [transport, setTransport] = useState<'http' | 'stdio'>(spec?.transport ?? 'http');
  const [url, setUrl] = useState(spec?.transport === 'http' ? spec.url : '');
  const [command, setCommand] = useState(spec?.transport === 'stdio' ? spec.command : 'npx');
  const [args, setArgs] = useState(spec?.transport === 'stdio' ? spec.args.join('\n') : '');
  const fields: InstallField[] = spec ? (spec.transport === 'http' ? spec.headers : spec.env) : [];
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(fields.map((f) => [f.name, f.default ?? ''])));
  // Ajout à la main : un jeton (http) ou des variables NOM=valeur (stdio), rangés dans le coffre.
  const [token, setToken] = useState('');
  const [envLines, setEnvLines] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => setError(undefined), [transport]);

  async function install() {
    const body: InstallRequest = {
      id,
      name: name || id,
      description: entry?.description ?? '',
      source: entry?.id ?? 'manuel',
      transport,
      url: transport === 'http' ? url : undefined,
      command: transport === 'stdio' ? command : undefined,
      args: transport === 'stdio' ? args.split('\n').map((a) => a.trim()).filter(Boolean) : [],
      fields: [],
    };
    if (spec) {
      for (const field of fields) {
        body.fields.push({ kind: transport === 'http' ? 'header' : 'env', name: field.name, value: values[field.name] ?? '', secret: field.secret, format: field.format });
      }
    } else if (transport === 'http' && token) {
      body.fields.push({ kind: 'header', name: 'Authorization', value: token, secret: true, format: 'Bearer {{value}}' });
    } else if (transport === 'stdio') {
      for (const line of envLines.split('\n').map((l) => l.trim()).filter(Boolean)) {
        const at = line.indexOf('=');
        if (at > 0) body.fields.push({ kind: 'env', name: line.slice(0, at).trim(), value: line.slice(at + 1), secret: true });
      }
    }
    const missing = fields.filter((f) => f.required && !values[f.name]);
    if (missing.length) return setError(`À remplir : ${missing.map((f) => f.label).join(', ')}`);
    setBusy(true);
    setError(undefined);
    try {
      const server = await toolsApi.install(body);
      if (server.last_error) setError(`Installé, mais la connexion échoue : ${server.last_error}`);
      else onInstalled();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    setBusy(false);
  }

  return (
    <section className="panel install">
      <div className="row between">
        <h2>{entry ? `Installer ${entry.name}` : 'Ajouter un serveur MCP'}</h2>
        <button className="ghost" onClick={onCancel}>
          Annuler
        </button>
      </div>
      {entry && !entry.verified && (
        <p className="warning-box">
          Publié par <strong>{entry.publisher}</strong>, sans vérification de Hive. Ses outils s’exécuteront dès que tu les actives pour un
          agent (tu peux les mettre « avec ton accord »), et ce que tu lui confies (jetons, données) passe par lui.
        </p>
      )}
      {transport === 'stdio' && (
        <p className="warning-box">Ce serveur sera téléchargé et lancé sur la machine qui fait tourner Hive. N’installe que du code de confiance.</p>
      )}
      {entry?.notes && <p className="muted">{entry.notes}</p>}

      <div className="row">
        <label className="field">
          <span>Identifiant (préfixe des outils)</span>
          <input className="mono" value={id} onChange={(e) => setId(slug(e.target.value))} />
        </label>
        <label className="field">
          <span>Nom affiché</span>
          <input value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        {!spec && (
          <label className="field">
            <span>Type</span>
            <select value={transport} onChange={(e) => setTransport(e.target.value as 'http' | 'stdio')}>
              <option value="http">Serveur distant (adresse)</option>
              <option value="stdio">Programme local (commande)</option>
            </select>
          </label>
        )}
      </div>

      {transport === 'http' ? (
        <label className="field">
          <span>Adresse du serveur</span>
          <input className="mono" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://exemple.fr/mcp" />
        </label>
      ) : (
        <div className="row">
          <label className="field narrow">
            <span>Commande</span>
            <input className="mono" value={command} onChange={(e) => setCommand(e.target.value)} />
          </label>
          <label className="field">
            <span>Arguments (un par ligne ; {'{{data}}'} = dossier de données de Hive)</span>
            <textarea className="mono" rows={3} value={args} onChange={(e) => setArgs(e.target.value)} />
          </label>
        </div>
      )}

      {fields.map((field) => (
        <label key={field.name} className="field">
          <span>
            {field.label} <code>{field.name}</code>
            {field.secret && ' (rangé dans le coffre)'}
            {!field.required && ' (facultatif)'}
          </span>
          <input
            type={field.secret ? 'password' : 'text'}
            className={field.secret ? '' : 'mono'}
            placeholder={field.placeholder}
            value={values[field.name] ?? ''}
            onChange={(e) => setValues({ ...values, [field.name]: e.target.value })}
          />
        </label>
      ))}
      {!spec && transport === 'http' && (
        <label className="field">
          <span>Jeton d’accès, envoyé en « Authorization: Bearer … » (facultatif, rangé dans le coffre)</span>
          <input type="password" value={token} onChange={(e) => setToken(e.target.value)} />
        </label>
      )}
      {!spec && transport === 'stdio' && (
        <label className="field">
          <span>Variables d’environnement, une par ligne NOM=valeur (rangées dans le coffre)</span>
          <textarea className="mono" rows={3} value={envLines} onChange={(e) => setEnvLines(e.target.value)} />
        </label>
      )}
      <ErrorBox message={error} />
      <div className="row">
        <button className="primary" onClick={install} disabled={busy || !id || (transport === 'http' ? !url : !command)}>
          {busy ? 'Connexion au serveur…' : 'Installer et se connecter'}
        </button>
        <span className="muted small">Hive se connecte tout de suite pour récupérer la liste des outils.</span>
      </div>
    </section>
  );
}

// ---- Coffre
function VaultTab() {
  const { data: secrets, error, reload } = useData(toolsApi.vault, []);
  const [name, setName] = useState('');
  const [value, setValue] = useState('');
  const [actionError, setActionError] = useState<string>();
  const [pendingDelete, setPendingDelete] = useState<string>();

  async function run(action: () => Promise<unknown>) {
    try {
      await action();
      setActionError(undefined);
    } catch (e) {
      setActionError(e instanceof Error ? e.message : String(e));
    }
    reload();
  }

  return (
    <>
      <p className="muted intro">
        Les secrets sont chiffrés dans la base. Ni l’interface ni Claude ne voient jamais leur valeur : seuls les noms s’affichent. Les jetons des
        serveurs MCP et de Google sont rangés ici automatiquement.
      </p>
      <ErrorBox message={error ?? actionError} />
      {secrets && secrets.length === 0 && <p className="muted empty-line">Le coffre est vide.</p>}
      {secrets && secrets.length > 0 && (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Nom</th>
                <th>Modifié</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {secrets.map((s) => (
                <tr key={s.name}>
                  <td className="mono">
                    <Icon name="lock" size={14} /> {s.name}
                  </td>
                  <td title={dateTime(s.updated_at)}>{ago(s.updated_at)}</td>
                  <td className="num">
                    {pendingDelete === s.name ? (
                      <button className="danger" onClick={() => run(() => toolsApi.deleteSecret(s.name))}>
                        Confirmer
                      </button>
                    ) : (
                      <button className="ghost" onClick={() => setPendingDelete(s.name)}>
                        Supprimer
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <h2 className="section-title">Ajouter ou remplacer un secret</h2>
      <div className="row">
        <input className="mono" placeholder="nom.du.secret" value={name} onChange={(e) => setName(e.target.value)} />
        <input type="password" placeholder="Valeur" value={value} onChange={(e) => setValue(e.target.value)} />
        <button
          disabled={!name || !value}
          onClick={() =>
            run(async () => {
              await toolsApi.setSecret(name, value);
              setName('');
              setValue('');
            })
          }
        >
          Enregistrer
        </button>
      </div>
    </>
  );
}
