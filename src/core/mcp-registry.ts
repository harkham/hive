// Index local du registre officiel MCP : copié page par page (une fois par jour), enrichi de signaux de popularité
// pris à la source (étoiles GitHub du dépôt, téléchargements npm), puis filtré et trié instantanément.
// Le registre lui-même ne donne aucune popularité, et les annuaires tiers qui en donnaient ne sont pas fiables.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { config } from '../config.ts';
import { fromRegistry, publisherLabel, type CatalogEntry, type RegistryField, type RegistryServer } from './catalog.ts';
import { now, parseJson } from './db.ts';
import { getSecret } from './vault.ts';

// ---- Le cache : un fichier SQLite à part (data/registre-mcp.db), reconstruit à volonté, inutile à sauvegarder.
// Si son schéma change, il est simplement effacé et recréé.
const CACHE_SCHEMA = 1;
let cacheDb: DatabaseSync | undefined;

function db(): DatabaseSync {
  if (cacheDb) return cacheDb;
  fs.mkdirSync(config.dataDir, { recursive: true });
  const d = new DatabaseSync(path.join(config.dataDir, 'registre-mcp.db'));
  d.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
  if ((d.prepare('PRAGMA user_version').get() as { user_version: number }).user_version !== CACHE_SCHEMA) {
    d.exec(`
      DROP TABLE IF EXISTS servers;
      DROP TABLE IF EXISTS kv;
      CREATE TABLE servers (
        name          TEXT PRIMARY KEY,          -- ex. io.github.github/github-mcp-server
        title         TEXT NOT NULL,
        description   TEXT NOT NULL DEFAULT '',
        publisher     TEXT NOT NULL,             -- espace de noms vérifié par le registre (domaine ou compte GitHub)
        kind          TEXT NOT NULL,             -- distant | npm | autre
        repository    TEXT,
        npm_package   TEXT,
        published_at  TEXT,
        updated_at    TEXT,
        data          TEXT NOT NULL,             -- JSON allégé : de quoi installer (sans nom, titre ni description)
        stars         INTEGER,                   -- étoiles GitHub du dépôt (NULL : inconnu)
        downloads     INTEGER,                   -- téléchargements npm sur 7 jours (NULL : inconnu)
        popularity_at TEXT,
        seen_at       TEXT NOT NULL
      );
      CREATE INDEX servers_stars ON servers(stars DESC);
      CREATE INDEX servers_downloads ON servers(downloads DESC);
      CREATE INDEX servers_npm ON servers(npm_package);
      CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL);
      PRAGMA user_version = ${CACHE_SCHEMA};
    `);
  }
  return (cacheDb = d);
}

const REGISTRY = 'https://registry.modelcontextprotocol.io/v0/servers';
const USER_AGENT = 'hive-agents';
/** Nom du secret qui contient un jeton GitHub (lecture des dépôts publics) pour récupérer les étoiles. */
export const GITHUB_TOKEN_SECRET = 'github.token';

// ---- État de la synchronisation (gardé en base pour survivre aux redémarrages)
export interface SyncState {
  running: boolean;
  phase: 'copie' | 'popularite' | null;
  seen: number;
  lastSuccessAt: string | null;
  lastError: string | null;
  count: number;
  starsAvailable: boolean;
}

let running: Promise<void> | null = null;
let progress = { phase: null as SyncState['phase'], seen: 0 };

function kvGet<T>(key: string): T | undefined {
  const row = db().prepare('SELECT value FROM kv WHERE key = ?').get(key) as { value: string } | undefined;
  return row ? parseJson<T>(row.value) : undefined;
}
function kvSet(key: string, value: unknown): void {
  db()
    .prepare('INSERT INTO kv (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')
    .run(key, JSON.stringify(value), now());
}

export function syncState(): SyncState {
  const count = (db().prepare('SELECT count(*) AS n FROM servers').get() as { n: number }).n;
  return {
    running: running !== null,
    phase: progress.phase,
    seen: progress.seen,
    lastSuccessAt: kvGet<string>('registry.lastSuccessAt') ?? null,
    lastError: kvGet<string>('registry.lastError') ?? null,
    count,
    starsAvailable: !!getSecret(GITHUB_TOKEN_SECRET),
  };
}

/** Lance la synchronisation en arrière-plan (une seule à la fois). */
export function startSync(fetchImpl: typeof fetch = fetch): Promise<void> {
  running ??= (async () => {
    try {
      await copyRegistry(fetchImpl);
      progress.phase = 'popularite';
      await enrichPopularity(fetchImpl);
      compact();
      kvSet('registry.lastSuccessAt', now());
      kvSet('registry.lastError', null);
    } catch (error) {
      kvSet('registry.lastError', error instanceof Error ? error.message : String(error));
      console.error('[registre MCP]', error);
    } finally {
      running = null;
      progress = { phase: null, seen: 0 };
    }
  })();
  return running;
}

/** Au démarrage : synchronise si l'index a plus d'un jour (ou n'existe pas). */
export function syncIfStale(): void {
  const last = kvGet<string>('registry.lastSuccessAt');
  if (!last || Date.now() - new Date(last).getTime() > 24 * 3600_000) void startSync();
}

async function copyRegistry(fetchImpl: typeof fetch): Promise<void> {
  progress = { phase: 'copie', seen: 0 };
  const startedAt = now();
  const upsert = db().prepare(`
    INSERT INTO servers (name, title, description, publisher, kind, repository, npm_package, published_at, updated_at, data, seen_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (name) DO UPDATE SET title = excluded.title, description = excluded.description, publisher = excluded.publisher,
      kind = excluded.kind, npm_package = excluded.npm_package, published_at = excluded.published_at, updated_at = excluded.updated_at,
      data = excluded.data, seen_at = excluded.seen_at,
      -- dépôt changé : l'ancienne popularité ne vaut plus
      stars = CASE WHEN servers.repository IS excluded.repository THEN servers.stars ELSE NULL END,
      repository = excluded.repository`);
  let cursor: string | undefined;
  do {
    const params = new URLSearchParams({ limit: '100', version: 'latest', ...(cursor ? { cursor } : {}) });
    const response = await fetchImpl(`${REGISTRY}?${params}`, { headers: { 'user-agent': USER_AGENT }, signal: AbortSignal.timeout(30_000) });
    if (!response.ok) throw new Error(`Registre MCP : réponse ${response.status}`);
    const page = (await response.json()) as {
      servers?: Array<{ server: RegistryServer; _meta?: Record<string, { publishedAt?: string; updatedAt?: string }> }>;
      metadata?: { nextCursor?: string };
    };
    db().exec('BEGIN');
    try {
      for (const item of page.servers ?? []) {
        const server = item.server;
        const official = item._meta?.['io.modelcontextprotocol.registry/official'];
        const npm = server.packages?.find((p) => p.registryType === 'npm')?.identifier ?? null;
        const remote = server.remotes?.some((r) => r.type === 'streamable-http' || r.type === 'sse');
        upsert.run(
          server.name,
          server.title ?? server.name.split('/').pop() ?? server.name,
          (server.description ?? '').slice(0, 600),
          publisherLabel(server.name),
          remote ? 'distant' : npm ? 'npm' : 'autre',
          server.repository?.url ?? null,
          npm,
          official?.publishedAt ?? null,
          official?.updatedAt ?? null,
          JSON.stringify(slim(server)),
          startedAt,
        );
        progress.seen++;
      }
      db().exec('COMMIT');
    } catch (error) {
      db().exec('ROLLBACK');
      throw error;
    }
    cursor = page.metadata?.nextCursor;
  } while (cursor);
  // Ce qui n'a pas été revu a été retiré du registre.
  db().prepare('DELETE FROM servers WHERE seen_at < ?').run(startedAt);
  // Des dizaines de milliers de lignes réécrites : on vide le journal SQLite pour qu'il ne garde pas leur double.
  db().exec('PRAGMA wal_checkpoint(TRUNCATE)');
}

/** Vide le journal SQLite, et compacte la base si plus d'un tiers de sa place est libre (ex. après avoir allégé les entrées). */
function compact(): void {
  db().exec('PRAGMA wal_checkpoint(TRUNCATE)');
  const pages = db().prepare('PRAGMA page_count').get() as { page_count: number };
  const free = db().prepare('PRAGMA freelist_count').get() as { freelist_count: number };
  if (free.freelist_count > pages.page_count / 3) {
    db().exec('VACUUM');
    db().exec('PRAGMA wal_checkpoint(TRUNCATE)');
  }
}

/** Seulement ce qui sert à afficher et installer (les entrées embarquent parfois des icônes en image). */
function slim(server: RegistryServer): RegistryServer {
  const field = (f: RegistryField) => ({ name: f.name, description: f.description, isRequired: f.isRequired, isSecret: f.isSecret, default: f.default });
  return {
    name: '', // déjà dans les colonnes name, title, description
    version: server.version,
    websiteUrl: server.websiteUrl,
    repository: server.repository?.url ? { url: server.repository.url } : undefined,
    remotes: server.remotes?.map((r) => ({ type: r.type, url: r.url, headers: r.headers?.map(field) })),
    packages: server.packages?.map((p) => ({
      registryType: p.registryType,
      identifier: p.identifier,
      version: p.version,
      transport: p.transport?.type ? { type: p.transport.type } : undefined,
      environmentVariables: p.environmentVariables?.map(field),
    })),
  };
}

// ---- Popularité
export function parseGithubRepo(url: string | null | undefined): { owner: string; name: string } | null {
  const match = url?.match(/github\.com[/:]([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?(?:[/#?].*)?$/);
  return match ? { owner: match[1]!, name: match[2]! } : null;
}

async function enrichPopularity(fetchImpl: typeof fetch): Promise<void> {
  const stale = new Date(Date.now() - 7 * 24 * 3600_000).toISOString();
  const rows = db()
    .prepare('SELECT name, repository, npm_package FROM servers WHERE popularity_at IS NULL OR popularity_at < ?')
    .all(stale) as Array<{ name: string; repository: string | null; npm_package: string | null }>;
  if (rows.length === 0) return;

  const stars = await githubStars(rows.map((r) => parseGithubRepo(r.repository)).filter((r) => r !== null), fetchImpl);
  const downloads = await npmDownloads([...new Set(rows.map((r) => r.npm_package).filter((p): p is string => !!p))], fetchImpl);

  const update = db().prepare('UPDATE servers SET stars = coalesce(?, stars), downloads = coalesce(?, downloads), popularity_at = ? WHERE name = ?');
  const at = now();
  db().exec('BEGIN');
  for (const row of rows) {
    const repo = parseGithubRepo(row.repository);
    const repoKey = repo && `${repo.owner}/${repo.name}`.toLowerCase();
    update.run(repoKey ? (stars.get(repoKey) ?? null) : null, row.npm_package ? (downloads.get(row.npm_package) ?? null) : null, at, row.name);
  }
  db().exec('COMMIT');
}

/** Étoiles GitHub, par lots de 80 dépôts dans une requête GraphQL. Sans jeton : rien (l'API publique est limitée à 60 requêtes/heure). */
async function githubStars(repos: Array<{ owner: string; name: string }>, fetchImpl: typeof fetch): Promise<Map<string, number>> {
  const result = new Map<string, number>();
  const token = getSecret(GITHUB_TOKEN_SECRET);
  if (!token) return result;
  const unique = [...new Map(repos.map((r) => [`${r.owner}/${r.name}`.toLowerCase(), r])).values()];
  for (let i = 0; i < unique.length; i += 80) {
    const chunk = unique.slice(i, i + 80);
    const query = `query { ${chunk
      .map((r, j) => `r${j}: repository(owner: ${JSON.stringify(r.owner)}, name: ${JSON.stringify(r.name)}) { stargazerCount }`)
      .join(' ')} }`;
    const response = await fetchImpl('https://api.github.com/graphql', {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'user-agent': USER_AGENT },
      body: JSON.stringify({ query }),
      signal: AbortSignal.timeout(30_000),
    });
    if (response.status === 401) throw new Error('Jeton GitHub refusé (secret github.token).');
    if (!response.ok) continue; // lot en échec : ces dépôts restent sans étoiles, on réessaiera dans une semaine
    const body = (await response.json()) as { data?: Record<string, { stargazerCount: number } | null> };
    chunk.forEach((repo, j) => {
      const count = body.data?.[`r${j}`]?.stargazerCount;
      if (typeof count === 'number') result.set(`${repo.owner}/${repo.name}`.toLowerCase(), count);
    });
  }
  return result;
}

/** Téléchargements npm sur 7 jours : par lots pour les paquets sans portée, un par un pour les paquets @portée/nom. */
async function npmDownloads(packages: string[], fetchImpl: typeof fetch): Promise<Map<string, number>> {
  const result = new Map<string, number>();
  const base = 'https://api.npmjs.org/downloads/point/last-week/';
  const get = async (path: string) => {
    const response = await fetchImpl(base + path, { headers: { 'user-agent': USER_AGENT }, signal: AbortSignal.timeout(20_000) });
    return response.ok ? ((await response.json()) as Record<string, any>) : null;
  };
  const unscoped = packages.filter((p) => !p.startsWith('@'));
  for (let i = 0; i < unscoped.length; i += 100) {
    const chunk = unscoped.slice(i, i + 100);
    const data = await get(chunk.join(',')).catch(() => null);
    if (!data) continue;
    if (chunk.length === 1 && typeof data.downloads === 'number') result.set(chunk[0]!, data.downloads);
    else for (const name of chunk) if (typeof data[name]?.downloads === 'number') result.set(name, data[name].downloads);
  }
  const scoped = packages.filter((p) => p.startsWith('@'));
  for (let i = 0; i < scoped.length; i += 6) {
    await Promise.all(
      scoped.slice(i, i + 6).map(async (name) => {
        const data = await get(name).catch(() => null);
        if (typeof data?.downloads === 'number') result.set(name, data.downloads);
      }),
    );
  }
  return result;
}

// ---- Parcourir
export type BrowseSort = 'popularite' | 'telechargements' | 'recents' | 'nom';
export interface BrowseItem extends CatalogEntry {
  stars: number | null;
  downloads: number | null;
  publishedAt: string | null;
  /** Nombre d'autres entrées du registre qui installent le même paquet npm (indice d'usurpation, popularité partagée). */
  samePackage: number;
}

const ORDER: Record<BrowseSort, string> = {
  popularite: 'stars DESC NULLS LAST, downloads DESC NULLS LAST, title COLLATE NOCASE',
  telechargements: 'downloads DESC NULLS LAST, stars DESC NULLS LAST, title COLLATE NOCASE',
  recents: 'published_at DESC NULLS LAST',
  nom: 'title COLLATE NOCASE',
};

export function browseRegistry(options: { q?: string; sort?: BrowseSort; kind?: 'tous' | 'distant' | 'npm'; offset?: number; limit?: number }) {
  const where: string[] = ["kind != 'autre'"]; // seulement ce que Hive sait installer
  const params: Array<string | number> = [];
  if (options.kind === 'distant' || options.kind === 'npm') {
    where.push('kind = ?');
    params.push(options.kind);
  }
  const q = options.q?.trim().toLowerCase();
  if (q) {
    where.push('(lower(name) LIKE ? OR lower(title) LIKE ? OR lower(description) LIKE ? OR lower(publisher) LIKE ?)');
    const like = `%${q}%`;
    params.push(like, like, like, like);
  }
  const clause = `WHERE ${where.join(' AND ')}`;
  const total = (db().prepare(`SELECT count(*) AS n FROM servers ${clause}`).get(...params) as { n: number }).n;
  const limit = Math.min(options.limit ?? 50, 100);
  const rows = db()
    .prepare(
      `SELECT name, title, description, data, stars, downloads, published_at,
         CASE WHEN npm_package IS NULL THEN 0 ELSE (SELECT count(*) - 1 FROM servers o WHERE o.npm_package = servers.npm_package) END AS same_package
       FROM servers ${clause} ORDER BY ${ORDER[options.sort ?? 'popularite']} LIMIT ? OFFSET ?`,
    )
    .all(...params, limit, options.offset ?? 0) as Array<{
    name: string;
    title: string;
    description: string;
    data: string;
    stars: number | null;
    downloads: number | null;
    published_at: string | null;
    same_package: number;
  }>;
  const items: BrowseItem[] = rows.map((row) => ({
    ...fromRegistry({ ...(JSON.parse(row.data) as RegistryServer), name: row.name, title: row.title, description: row.description }),
    stars: row.stars,
    downloads: row.downloads,
    publishedAt: row.published_at,
    samePackage: row.same_package,
  }));
  return { total, items };
}
