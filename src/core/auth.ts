// La connexion à Hive : un mot de passe (Hive n'en garde que l'empreinte scrypt) et des sessions de 30 jours, prolongées
// tant qu'on s'en sert. Le premier mot de passe se choisit avec un code écrit dans les journaux du serveur : personne
// d'autre que celui qui a la main sur le serveur ne peut le choisir, même si Hive est exposé avant. Mot de passe oublié :
// src/mot-de-passe-oublie.ts, sur le serveur. Les essais sont limités par adresse : après 5 erreurs, il faut attendre
// de plus en plus longtemps (jamais de blocage pour tout le monde : un inconnu ne doit pas pouvoir t'empêcher d'entrer).
import { createHash, randomBytes, randomInt, scrypt as scryptCallback, timingSafeEqual, type ScryptOptions } from 'node:crypto';
import { db, now } from './db.ts';

export const MIN_PASSWORD = 12;
export const SESSION_DAYS = 30;
const DAY = 86_400_000;

const scrypt = (password: string, salt: Buffer, options: ScryptOptions): Promise<Buffer> =>
  new Promise((resolve, reject) => scryptCallback(password, salt, 32, options, (error, key) => (error ? reject(error) : resolve(key))));
const COST = { N: 2 ** 15, r: 8, p: 1 };
const derive = (password: string, salt: Buffer, cost = COST) =>
  scrypt(password.normalize('NFC'), salt, { ...cost, maxmem: 256 * cost.N * cost.r });

const httpError = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
const digest = (value: string): Buffer => createHash('sha256').update(value).digest();

// ---- Le mot de passe

export const passwordIsSet = (): boolean => !!db().prepare('SELECT 1 FROM auth_password WHERE id = 1').get();

export async function checkPassword(password: string): Promise<boolean> {
  const row = db().prepare('SELECT hash FROM auth_password WHERE id = 1').get() as { hash: string } | undefined;
  if (!row) return false;
  const [scheme, N, r, p, salt, expected] = row.hash.split('$');
  if (scheme !== 'scrypt' || !salt || !expected) throw new Error('Empreinte du mot de passe illisible.');
  const actual = await derive(password, Buffer.from(salt, 'base64url'), { N: Number(N), r: Number(r), p: Number(p) });
  const wanted = Buffer.from(expected, 'base64url');
  return actual.length === wanted.length && timingSafeEqual(actual, wanted);
}

/** Change le mot de passe et ferme toutes les sessions (celle qui le change en rouvre une juste après). */
export async function setPassword(password: string): Promise<void> {
  if (password.length < MIN_PASSWORD) throw httpError(400, `Le mot de passe doit faire au moins ${MIN_PASSWORD} caractères.`);
  const salt = randomBytes(16);
  const key = await derive(password, salt);
  const hash = ['scrypt', COST.N, COST.r, COST.p, salt.toString('base64url'), key.toString('base64url')].join('$');
  const d = db();
  d.exec('BEGIN');
  try {
    d.prepare(
      'INSERT INTO auth_password (id, hash, updated_at) VALUES (1, ?, ?) ON CONFLICT (id) DO UPDATE SET hash = excluded.hash, updated_at = excluded.updated_at',
    ).run(hash, now());
    d.prepare('DELETE FROM sessions').run();
    d.exec('COMMIT');
  } catch (error) {
    d.exec('ROLLBACK');
    throw error;
  }
  setupCode = null;
}

/** Mot de passe oublié : l'efface et ferme toutes les sessions (src/mot-de-passe-oublie.ts). */
export function forgetPassword(): void {
  db().prepare('DELETE FROM auth_password').run();
  db().prepare('DELETE FROM sessions').run();
}

// ---- Le code de première connexion

let setupCode: string | null = null;
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** Sans mot de passe : crée le code de première connexion (s'il n'existe pas encore) et l'écrit dans les journaux. */
export function ensureSetupCode(): void {
  if (setupCode || passwordIsSet()) return;
  const chars = Array.from({ length: 12 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
  setupCode = chars.match(/.{4}/g)!.join('-');
  console.log(`[connexion] Aucun mot de passe. Code de première connexion : ${setupCode} (il change à chaque redémarrage).`);
}

export function checkSetupCode(code: string): boolean {
  if (!setupCode) return false;
  const typed = code.toUpperCase().replace(/[^A-Z0-9]/g, '');
  return timingSafeEqual(digest(typed), digest(setupCode.replaceAll('-', '')));
}

// ---- Les sessions

export function createSession(userAgent: string | undefined): string {
  const token = randomBytes(32).toString('base64url');
  const at = Date.now();
  db()
    .prepare('INSERT INTO sessions (token_hash, created_at, expires_at, user_agent) VALUES (?, ?, ?, ?)')
    .run(digest(token).toString('hex'), new Date(at).toISOString(), new Date(at + SESSION_DAYS * DAY).toISOString(), userAgent?.slice(0, 200) ?? null);
  return token;
}

/** La session est-elle ouverte ? Elle est prolongée au plus une fois par jour (renewed : renvoyer son cookie). */
export function checkSession(token: string | undefined): { valid: boolean; renewed: boolean } {
  if (!token) return { valid: false, renewed: false };
  const hash = digest(token).toString('hex');
  const row = db().prepare('SELECT expires_at FROM sessions WHERE token_hash = ?').get(hash) as { expires_at: string } | undefined;
  const at = Date.now();
  if (!row || Date.parse(row.expires_at) <= at) {
    if (row) db().prepare('DELETE FROM sessions WHERE token_hash = ?').run(hash);
    return { valid: false, renewed: false };
  }
  if (Date.parse(row.expires_at) - at > (SESSION_DAYS - 1) * DAY) return { valid: true, renewed: false };
  db().prepare('UPDATE sessions SET expires_at = ? WHERE token_hash = ?').run(new Date(at + SESSION_DAYS * DAY).toISOString(), hash);
  return { valid: true, renewed: true };
}

export function deleteSession(token: string | undefined): void {
  if (token) db().prepare('DELETE FROM sessions WHERE token_hash = ?').run(digest(token).toString('hex'));
}

/** Ferme toutes les sessions sauf celle-ci (les autres appareils). */
export function deleteOtherSessions(token: string): void {
  db().prepare('DELETE FROM sessions WHERE token_hash != ?').run(digest(token).toString('hex'));
}

export function countSessions(): number {
  db().prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now());
  return (db().prepare('SELECT count(*) AS n FROM sessions').get() as { n: number }).n;
}

// ---- Les essais, par adresse

const attempts = new Map<string, { failures: number; last: number; until: number }>();
const WINDOW = 15 * 60_000;
const FREE_ATTEMPTS = 5;

/** Les secondes à attendre avant un nouvel essai depuis cette adresse (0 : tout de suite). */
export function waitBeforeAttempt(ip: string): number {
  const entry = attempts.get(ip);
  return entry ? Math.max(0, Math.ceil((entry.until - Date.now()) / 1000)) : 0;
}

/** Une erreur de plus : au-delà de 5 en 15 minutes, 5 s d'attente, puis le double à chaque erreur (15 min au plus). */
export function recordFailure(ip: string): void {
  const at = Date.now();
  if (attempts.size > 10_000) for (const [key, e] of attempts) if (at - e.last > WINDOW && at >= e.until) attempts.delete(key);
  const previous = attempts.get(ip);
  const entry = previous && at - previous.last <= WINDOW ? previous : { failures: 0, last: at, until: 0 };
  entry.failures++;
  entry.last = at;
  if (entry.failures >= FREE_ATTEMPTS) entry.until = at + Math.min(WINDOW, 5000 * 2 ** (entry.failures - FREE_ATTEMPTS));
  attempts.set(ip, entry);
}

export function recordSuccess(ip: string): void {
  attempts.delete(ip);
}
