// La connexion à Hive, sur l'application complète (src/app.ts) : chaque route est derrière la connexion, sauf la liste
// ouverte ; premier mot de passe avec le code des journaux ; essais limités par adresse ; sessions. Aucun appel réseau.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-connexion-'));
process.env.DATA_DIR = path.join(dir, 'data');
process.env.HIVE_URL = 'https://hive.test';
// Une interface construite minimale : la page, un fichier, le service worker.
const webDist = path.join(dir, 'web');
fs.mkdirSync(path.join(webDist, 'assets'), { recursive: true });
fs.writeFileSync(path.join(webDist, 'index.html'), '<!doctype html><title>Hive</title>');
fs.writeFileSync(path.join(webDist, 'assets', 'app.js'), 'console.log(1)');
fs.writeFileSync(path.join(webDist, 'sw.js'), '// sw');

// Le code de première connexion est écrit dans les journaux : on le lit au passage.
const logged: string[] = [];
const log = console.log;
console.log = (...args: unknown[]) => {
  logged.push(args.join(' '));
  log(...args);
};
const setupCode = () => logged.map((l) => /Code de première connexion : ([A-Z0-9-]+)/.exec(l)?.[1]).filter(Boolean).at(-1)!;

const { loadAgents } = await import('../src/core/registry.ts');
const { buildApp } = await import('../src/app.ts');
const { OPEN_ROUTES } = await import('../src/api-auth.ts');
const { forgetPassword } = await import('../src/core/auth.ts');
const { db } = await import('../src/core/db.ts');
await loadAgents();
const app = await buildApp({ webDist });
await app.ready();

const PASSWORD = 'une phrase de passe assez longue';
const json = (payload: unknown, extra: Record<string, string> = {}) => ({ payload: JSON.stringify(payload), headers: { 'content-type': 'application/json', ...extra } });
const cookieOf = (res: { headers: Record<string, unknown> }) => String(res.headers['set-cookie'] ?? '').split(';')[0]!;

test('chaque route hors de la liste ouverte demande une session', async () => {
  // La liste ouverte elle-même est figée ici : l'élargir doit être une décision, pas un oubli.
  assert.deepEqual(
    [...OPEN_ROUTES].sort(),
    // /mcp/execution : le pont de Claude Code, protégé par le secret de son exécution (test/dev.test.ts).
    ['/*', '/api/auth/connexion', '/api/auth/etat', '/api/auth/premiere-connexion', '/confidentialite', '/healthz', '/hooks/:agentId', '/mcp/execution'],
  );
  // L'arbre des routes (« ├── /api/agents (GET) » puis « │   └── /:id (PUT) ») : chaque niveau complète le chemin.
  const routes: Array<{ url: string; method: string }> = [];
  const stack: string[] = [];
  for (const line of app.printRoutes({ commonPrefix: false }).split('\n')) {
    const m = /^((?:│ {3}| {4})*)[├└]── (\S+)(?: \(([^)]+)\))?$/.exec(line);
    if (!m) continue;
    const depth = m[1]!.length / 4;
    stack.length = depth;
    stack.push(m[2]!);
    // Les fichiers de l'interface (« /* ») s'affichent « * » à la racine.
    const url = stack.join('');
    for (const method of m[3]?.split(', ') ?? []) routes.push({ url: url.startsWith('/') ? url : `/${url}`, method });
  }
  assert.ok(routes.length > 60, `${routes.length} routes seulement : la liste est-elle bien lue ?`);
  for (const route of routes.filter((r) => !OPEN_ROUTES.has(r.url) && r.method !== 'OPTIONS')) {
    const url = route.url.replace(/:\w+/g, '1');
    const res = await app.inject({ method: route.method as 'GET', url });
    assert.equal(res.statusCode, 401, `${route.method} ${route.url} répond ${res.statusCode}`);
    if (route.method !== 'HEAD') assert.deepEqual(res.json(), { error: 'Connexion requise' }, `${route.method} ${route.url}`);
  }
});

test('sans session : l’interface, /healthz, l’état de la connexion et l’appel externe restent accessibles', async () => {
  for (const url of ['/', '/assets/app.js', '/sw.js', '/une/page/de/l-interface', '/healthz']) {
    assert.equal((await app.inject({ url })).statusCode, 200, url);
  }
  assert.equal((await app.inject({ url: '/une/page' })).body, '<!doctype html><title>Hive</title>');
  assert.equal((await app.inject({ url: '/api/inconnue' })).statusCode, 404);
  assert.equal((await app.inject({ method: 'POST', url: '/hooks/carnet', payload: 'x' })).json().error, 'Clé absente ou invalide.');
  assert.deepEqual((await app.inject({ url: '/api/auth/etat' })).json(), { connecte: false, motDePasseDefini: false });
  // Les règles de confidentialité : publiques (Google les lit), avec la phrase sur l'utilisation limitée qu'il exige.
  const privacy = await app.inject({ url: '/confidentialite' });
  assert.deepEqual([privacy.statusCode, privacy.headers['content-type']], [200, 'text/html; charset=utf-8']);
  assert.match(privacy.body, /y compris les exigences d’utilisation limitée/);
});

test('premier mot de passe : seulement avec le code des journaux ; le cookie de session est protégé', async () => {
  assert.match(setupCode(), /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  const ip = { remoteAddress: '192.0.2.1' };
  assert.equal((await app.inject({ method: 'POST', url: '/api/auth/connexion', ...json({ motDePasse: PASSWORD }), ...ip })).statusCode, 409);
  const wrong = await app.inject({ method: 'POST', url: '/api/auth/premiere-connexion', ...json({ code: 'AAAA-BBBB-CCCC', motDePasse: PASSWORD }), ...ip });
  assert.deepEqual([wrong.statusCode, wrong.json().error], [401, 'Code incorrect : il est écrit dans les journaux du serveur.']);
  const short = await app.inject({ method: 'POST', url: '/api/auth/premiere-connexion', ...json({ code: setupCode(), motDePasse: 'court' }), ...ip });
  assert.deepEqual([short.statusCode, short.json().error], [400, 'Le mot de passe doit faire au moins 12 caractères.']);

  // Le code se tape sans tirets ni majuscules.
  const typed = setupCode().replaceAll('-', '').toLowerCase();
  const ok = await app.inject({ method: 'POST', url: '/api/auth/premiere-connexion', ...json({ code: typed, motDePasse: PASSWORD }), ...ip });
  assert.equal(ok.statusCode, 200, ok.body);
  assert.match(String(ok.headers['set-cookie']), /^hive_session=[\w-]{43}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=2592000; Secure$/);
  const cookie = cookieOf(ok);
  assert.equal((await app.inject({ url: '/api/overview', headers: { cookie } })).statusCode, 200);
  assert.deepEqual((await app.inject({ url: '/api/auth/etat', headers: { cookie } })).json(), { connecte: true, motDePasseDefini: true, sessions: 1 });
  const again = await app.inject({ method: 'POST', url: '/api/auth/premiere-connexion', ...json({ code: typed, motDePasse: PASSWORD }), ...ip });
  assert.equal(again.statusCode, 409);
});

test('essais limités par adresse (celle qu’ajoute le relais), sans bloquer les autres', async () => {
  // Derrière Traefik : l'adresse du visiteur est la dernière du X-Forwarded-For ; une adresse ajoutée devant est ignorée.
  const from = (ip: string, spoof = '') => ({ remoteAddress: '10.42.0.7', headers: { 'content-type': 'application/json', 'x-forwarded-for': `${spoof}${ip}` } });
  const attempt = (ip: string, password: string, spoof = '') =>
    app.inject({ method: 'POST', url: '/api/auth/connexion', payload: JSON.stringify({ motDePasse: password }), ...from(ip, spoof) });
  for (let i = 0; i < 5; i++) assert.equal((await attempt('203.0.113.5', 'mauvais mot de passe')).statusCode, 401);
  const blocked = await attempt('203.0.113.5', PASSWORD);
  assert.equal(blocked.statusCode, 429, 'même le bon mot de passe attend');
  assert.match(blocked.json().error, /^Trop d’essais : réessaie dans [1-5] s\.$/);
  assert.equal((await attempt('203.0.113.5', PASSWORD, '198.51.100.1, ')).statusCode, 429, 'une adresse inventée devant ne change rien');
  const other = await attempt('198.51.100.20', PASSWORD);
  assert.equal(other.statusCode, 200, 'une autre adresse entre');
});

test('les requêtes qui modifient quelque chose doivent venir de HIVE_URL', async () => {
  const login = await app.inject({ method: 'POST', url: '/api/auth/connexion', ...json({ motDePasse: PASSWORD }), remoteAddress: '192.0.2.50' });
  const cookie = cookieOf(login);
  const evil = await app.inject({ method: 'POST', url: '/api/auth/deconnexion', headers: { cookie, origin: 'https://ailleurs.test' } });
  assert.deepEqual([evil.statusCode, evil.json().error], [403, 'Origine refusée.']);
  assert.equal((await app.inject({ url: '/api/overview', headers: { cookie } })).statusCode, 200, 'toujours connecté');
  const own = await app.inject({ method: 'POST', url: '/api/auth/deconnexion', headers: { cookie, origin: 'https://hive.test' } });
  assert.equal(own.statusCode, 200);
  assert.match(String(own.headers['set-cookie']), /^hive_session=; .*Max-Age=0/);
  assert.equal((await app.inject({ url: '/api/overview', headers: { cookie } })).statusCode, 401, 'déconnecté');
});

test('changer le mot de passe ferme les autres sessions ; une session se prolonge, puis expire', async () => {
  const login = () => app.inject({ method: 'POST', url: '/api/auth/connexion', ...json({ motDePasse: PASSWORD }), remoteAddress: '192.0.2.60' });
  const phone = cookieOf(await login());
  const laptop = cookieOf(await login());
  const wrong = await app.inject({ method: 'POST', url: '/api/auth/mot-de-passe', ...json({ actuel: 'faux', nouveau: 'un autre mot de passe' }, { cookie: laptop }), remoteAddress: '192.0.2.61' });
  assert.deepEqual([wrong.statusCode, wrong.json().error], [400, 'Mot de passe actuel incorrect.']);
  const changed = await app.inject({ method: 'POST', url: '/api/auth/mot-de-passe', ...json({ actuel: PASSWORD, nouveau: 'un autre mot de passe' }, { cookie: laptop }) });
  assert.deepEqual(changed.json(), { sessions: 1 });
  const fresh = cookieOf(changed);
  assert.equal((await app.inject({ url: '/api/overview', headers: { cookie: phone } })).statusCode, 401, 'le téléphone doit se reconnecter');
  assert.equal((await app.inject({ url: '/api/overview', headers: { cookie: laptop } })).statusCode, 401);
  assert.equal((await app.inject({ url: '/api/overview', headers: { cookie: fresh } })).statusCode, 200);

  // Près de l'échéance : prolongée, avec un nouveau cookie ; échue : refusée.
  db().prepare('UPDATE sessions SET expires_at = ?').run(new Date(Date.now() + 3 * 86_400_000).toISOString());
  const renewed = await app.inject({ url: '/api/overview', headers: { cookie: fresh } });
  assert.match(String(renewed.headers['set-cookie']), /Max-Age=2592000/);
  db().prepare('UPDATE sessions SET expires_at = ?').run(new Date(Date.now() - 1000).toISOString());
  assert.equal((await app.inject({ url: '/api/overview', headers: { cookie: fresh } })).statusCode, 401);
});

test('mot de passe oublié (sur le serveur) : plus de mot de passe, plus de session, un nouveau code dans les journaux', async () => {
  const cookie = cookieOf(
    await app.inject({ method: 'POST', url: '/api/auth/connexion', ...json({ motDePasse: 'un autre mot de passe' }), remoteAddress: '192.0.2.70' }),
  );
  const before = setupCode();
  forgetPassword();
  assert.equal((await app.inject({ url: '/api/overview', headers: { cookie } })).statusCode, 401);
  assert.deepEqual((await app.inject({ url: '/api/auth/etat' })).json(), { connecte: false, motDePasseDefini: false });
  assert.notEqual(setupCode(), before, 'un nouveau code, écrit dans les journaux');
});
