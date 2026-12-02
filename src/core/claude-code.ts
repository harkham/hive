// L'abonnement Claude Code de la section Développement : le token (coffre), le seuil au-delà duquel Hive ne lance plus
// rien, et le dernier niveau connu de l'abonnement, que Claude Code donne à chaque exécution (rate_limit_event).
import { spawn } from 'node:child_process';
import readline from 'node:readline';
import { db, now, parseJson } from './db.ts';
import { envGit, homeJetable } from './espaces.ts';
import { deleteSecret, getSecret, setSecret } from './vault.ts';

/** Le token de `claude setup-token` (abonnement Pro, Max…), dans le coffre. */
const TOKEN = 'claude-code.token';

/** Une fenêtre de l'abonnement : la part utilisée (0 à 1) et sa remise à zéro. */
export interface UsageWindow {
  utilization: number;
  resetsAt: string | null;
}

/** Le niveau de l'abonnement, tel que Claude Code l'a donné la dernière fois. */
export interface Usage {
  week: UsageWindow | null;
  session: UsageWindow | null;
  at: string;
}

export interface ClaudeCodeSettings {
  /** En pourcentage de la semaine : à partir de là, rien ne se lance et ce qui tourne s'arrête. */
  weekLimit: number;
  /** En pourcentage de la session de 5 heures (null : pas de seuil), pour te laisser de quoi travailler. */
  sessionLimit: number | null;
}

const DEFAULTS: ClaudeCodeSettings = { weekLimit: 60, sessionLimit: null };

function read<T>(key: string): T | undefined {
  const row = db().prepare('SELECT value FROM dev_settings WHERE key = ?').get(key) as { value: string } | undefined;
  return row ? parseJson<T>(row.value) : undefined;
}

function write(key: string, value: unknown): void {
  db()
    .prepare('INSERT INTO dev_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')
    .run(key, JSON.stringify(value), now());
}

export function claudeCodeToken(): string | undefined {
  return getSecret(TOKEN);
}

export function saveClaudeCodeToken(token: string): void {
  const value = token.replace(/\s+/g, '');
  if (!/^sk-ant-oat\d+-[A-Za-z0-9_-]{20,}$/.test(value)) {
    throw Object.assign(new Error('Ce n’est pas un token de « claude setup-token » (il commence par sk-ant-oat).'), { statusCode: 400 });
  }
  setSecret(TOKEN, value);
}

export function forgetClaudeCodeToken(): void {
  deleteSecret(TOKEN);
}

export function getClaudeCodeSettings(): ClaudeCodeSettings {
  return { ...DEFAULTS, ...read<Partial<ClaudeCodeSettings>>('claude-code.settings') };
}

export function saveClaudeCodeSettings(patch: Partial<ClaudeCodeSettings>): ClaudeCodeSettings {
  const next = { ...getClaudeCodeSettings(), ...patch };
  write('claude-code.settings', next);
  return next;
}

/** Le niveau gardé, sans les fenêtres déjà remises à zéro depuis (leur niveau ne vaut plus). */
export function getUsage(): Usage | null {
  const usage = read<Usage>('claude-code.usage');
  if (!usage) return null;
  const fresh = (window: UsageWindow | null) => (window && (!window.resetsAt || new Date(window.resetsAt).getTime() > Date.now()) ? window : null);
  return { ...usage, week: fresh(usage.week), session: fresh(usage.session) };
}

export function saveUsage(usage: Omit<Usage, 'at'>): void {
  write('claude-code.usage', { ...usage, at: now() });
}

/** Le seuil dépassé, en une phrase ; null s'il reste de la marge (ou si le niveau n'est pas connu). */
export function overLimit(usage: Pick<Usage, 'week' | 'session'> | null, settings = getClaudeCodeSettings()): string | null {
  const percent = (w: UsageWindow) => Math.round(w.utilization * 100);
  if (usage?.week && percent(usage.week) >= settings.weekLimit) {
    return `la semaine de l’abonnement en est à ${percent(usage.week)} % (seuil : ${settings.weekLimit} %)`;
  }
  if (usage?.session && settings.sessionLimit !== null && percent(usage.session) >= settings.sessionLimit) {
    return `la session de 5 heures en est à ${percent(usage.session)} % (seuil : ${settings.sessionLimit} %)`;
  }
  return null;
}

/** Ce que Claude Code met dans rate_limit_event (rate_limit_info), ramené à nos fenêtres ; null s'il manque la semaine. */
export function usageFromRateLimit(info: unknown): Omit<Usage, 'at'> | null {
  const windows = (info as { unifiedWindows?: Record<string, { utilization?: unknown; resetsAt?: unknown }> } | null)?.unifiedWindows;
  const window = (raw: { utilization?: unknown; resetsAt?: unknown } | undefined): UsageWindow | null =>
    raw && typeof raw.utilization === 'number'
      ? { utilization: raw.utilization, resetsAt: typeof raw.resetsAt === 'number' ? new Date(raw.resetsAt * 1000).toISOString() : null }
      : null;
  const week = window(windows?.seven_day);
  return week ? { week, session: window(windows?.five_hour) } : null;
}

/**
 * Demande à Claude Code où en est l'abonnement : une requête minuscule (Haiku, « OK »), arrêtée dès que le niveau
 * arrive. Consomme un peu de la session ; c'est le bouton « Actualiser » de la page Développement.
 */
export function sonderAbonnement(): Promise<Usage> {
  const token = claudeCodeToken();
  if (!token) return Promise.reject(Object.assign(new Error('Ajoute d’abord le token de l’abonnement.'), { statusCode: 400 }));
  const home = homeJetable('sonde');
  return new Promise<Usage>((resolve, reject) => {
    const enfant = spawn('claude', ['-p', '--output-format', 'stream-json', '--verbose', '--model', 'claude-haiku-5-5', '--tools', '', '--setting-sources', 'user', '--strict-mcp-config'], {
      cwd: home.chemin,
      env: envGit({ HOME: home.chemin, CLAUDE_CODE_OAUTH_TOKEN: token, DISABLE_AUTOUPDATER: '1' }),
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let found: Omit<Usage, 'at'> | null = null;
    let apiKey: string | null = null;
    let erreurs = '';
    const minuteur = setTimeout(() => enfant.kill('SIGTERM'), 60_000);
    enfant.on('error', (error: NodeJS.ErrnoException) => {
      clearTimeout(minuteur);
      reject(error.code === 'ENOENT' ? new Error('Claude Code n’est pas installé ici : commande « claude » introuvable.') : error);
    });
    enfant.stderr.on('data', (chunk: Buffer) => (erreurs = (erreurs + chunk.toString()).slice(-2000)));
    readline.createInterface({ input: enfant.stdout }).on('line', (ligne) => {
      const message = parseJson<Record<string, any>>(ligne);
      if (message?.type === 'system' && message.subtype === 'init' && message.apiKeySource !== 'none') {
        apiKey = String(message.apiKeySource);
        enfant.kill('SIGTERM');
      }
      if (message?.type === 'rate_limit_event' && !found) {
        found = usageFromRateLimit(message.rate_limit_info);
        enfant.kill('SIGTERM');
      }
    });
    enfant.on('close', () => {
      clearTimeout(minuteur);
      if (apiKey) return reject(new Error(`Claude Code utiliserait une clé API (${apiKey}) : arrêté.`));
      const usage = found as Omit<Usage, 'at'> | null;
      if (!usage) return reject(new Error(`Claude Code n’a pas donné le niveau de l’abonnement.${erreurs.trim() ? ` ${erreurs.trim()}` : ''}`));
      saveUsage(usage);
      resolve(getUsage()!);
    });
    enfant.stdin.end('Réponds juste OK.');
  }).finally(home.effacer);
}
