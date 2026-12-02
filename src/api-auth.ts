// La connexion devant toutes les routes de Hive. Par défaut, chaque route demande une session : seules passent la page
// de connexion, les fichiers de l'interface, /healthz (sondes du cluster), POST /hooks/<agent> (qui a sa clé d'API) et
// /confidentialite (les règles de confidentialité, que Google demande pour publier l'application OAuth).
// Une route ajoutée plus tard est donc protégée d'office (test/connexion.test.ts le vérifie route par route).
//
// Le cookie : HttpOnly, SameSite=Lax (les retours de connexion Google et MCP arrivent d'un autre site), Secure si
// HIVE_URL est en https. Les requêtes qui modifient quelque chose doivent venir de HIVE_URL : Hive ne se fie pas aux
// en-têtes du relais (Traefik lui parle en http).
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { config } from './config.ts';
import {
  checkPassword,
  checkSession,
  checkSetupCode,
  countSessions,
  createSession,
  deleteOtherSessions,
  deleteSession,
  ensureSetupCode,
  passwordIsSet,
  recordFailure,
  recordSuccess,
  SESSION_DAYS,
  setPassword,
  waitBeforeAttempt,
} from './core/auth.ts';

const COOKIE = 'hive_session';
/** Les seules routes ouvertes sans session ('/*' : les fichiers de l'interface, servis par @fastify/static). */
export const OPEN_ROUTES = new Set([
  '/healthz',
  '/hooks/:agentId',
  // Le pont de Claude Code vers les outils de Hive : il a le secret de son exécution (src/core/pont-mcp.ts).
  '/mcp/execution',
  '/api/auth/etat',
  '/api/auth/connexion',
  '/api/auth/premiere-connexion',
  '/confidentialite',
  '/*',
]);

const secure = config.publicUrl.startsWith('https://');
const allowedOrigin = new URL(config.publicUrl).origin;

function readCookie(req: FastifyRequest): string | undefined {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [name, ...value] = part.trim().split('=');
    if (name === COOKIE) return value.join('=') || undefined;
  }
  return undefined;
}

function setCookie(reply: FastifyReply, token: string | null): void {
  const parts = [`${COOKIE}=${token ?? ''}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${token ? SESSION_DAYS * 86_400 : 0}`];
  reply.header('set-cookie', [...parts, ...(secure ? ['Secure'] : [])].join('; '));
}

/** Session ouverte ? Prolonge son cookie au passage. */
function authenticated(req: FastifyRequest, reply: FastifyReply): boolean {
  const token = readCookie(req);
  const { valid, renewed } = checkSession(token);
  if (renewed) setCookie(reply, token!);
  return valid;
}

/** Trop d'erreurs depuis cette adresse : la réponse à renvoyer, ou null. */
/** Une connexion venue de la machine elle-même (ou d'un autre conteneur du pod). L'adresse de la connexion, pas celle
 * annoncée par un en-tête X-Forwarded-For, qui se forge. */
export const deLaBoucleLocale = (req: FastifyRequest) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '');

function throttled(req: FastifyRequest, reply: FastifyReply) {
  const wait = waitBeforeAttempt(req.ip);
  return wait > 0 ? reply.status(429).header('retry-after', String(wait)).send({ error: `Trop d’essais : réessaie dans ${wait} s.` }) : null;
}

export async function registerAuth(app: FastifyInstance): Promise<void> {
  app.addHook('onRequest', async (req, reply) => {
    const route = req.routeOptions.url;
    // Sur le serveur, Claude Code tourne dans un autre conteneur du pod, qui partage son réseau : de là, Hive ne répond
    // qu'au pont (sinon, il pourrait par exemple essayer des mots de passe en forgeant son adresse).
    if (config.claudeCodeLanceur && deLaBoucleLocale(req) && route !== '/mcp/execution') {
      return reply.status(403).send({ error: 'Depuis le pod, seul le pont de Claude Code répond.' });
    }
    // Une requête qui modifie quelque chose depuis la page d'un autre site : refusée (en plus de SameSite=Lax).
    const origin = req.headers.origin;
    if (origin && origin !== allowedOrigin && route !== '/hooks/:agentId' && !['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      return reply.status(403).send({ error: 'Origine refusée.' });
    }
    if (route !== undefined && OPEN_ROUTES.has(route)) return;
    if (!authenticated(req, reply)) return reply.status(401).send({ error: 'Connexion requise' });
  });

  app.get('/api/auth/etat', async (req, reply) => {
    const set = passwordIsSet();
    if (!set) ensureSetupCode();
    const connected = set && authenticated(req, reply);
    return { connecte: connected, motDePasseDefini: set, ...(connected ? { sessions: countSessions() } : {}) };
  });

  app.post('/api/auth/connexion', async (req, reply) => {
    const { motDePasse } = z.object({ motDePasse: z.string().max(200) }).parse(req.body);
    if (throttled(req, reply)) return reply;
    if (!passwordIsSet()) return reply.status(409).send({ error: 'Aucun mot de passe : choisis-en un avec le code de première connexion.' });
    if (!(await checkPassword(motDePasse))) {
      recordFailure(req.ip);
      return reply.status(401).send({ error: 'Mot de passe incorrect.' });
    }
    recordSuccess(req.ip);
    setCookie(reply, createSession(req.headers['user-agent']));
    return { connecte: true };
  });

  // Le premier mot de passe, avec le code écrit dans les journaux du serveur.
  app.post('/api/auth/premiere-connexion', async (req, reply) => {
    const { code, motDePasse } = z.object({ code: z.string().max(40), motDePasse: z.string().max(200) }).parse(req.body);
    if (throttled(req, reply)) return reply;
    if (passwordIsSet()) return reply.status(409).send({ error: 'Un mot de passe existe déjà : connecte-toi.' });
    ensureSetupCode();
    if (!checkSetupCode(code)) {
      recordFailure(req.ip);
      return reply.status(401).send({ error: 'Code incorrect : il est écrit dans les journaux du serveur.' });
    }
    await setPassword(motDePasse);
    recordSuccess(req.ip);
    setCookie(reply, createSession(req.headers['user-agent']));
    return { connecte: true };
  });

  // Les routes suivantes demandent une session (elles ne sont pas dans OPEN_ROUTES).
  app.post('/api/auth/deconnexion', async (req, reply) => {
    deleteSession(readCookie(req));
    setCookie(reply, null);
    return { connecte: false };
  });

  app.post('/api/auth/mot-de-passe', async (req, reply) => {
    const { actuel, nouveau } = z.object({ actuel: z.string().max(200), nouveau: z.string().max(200) }).parse(req.body);
    if (throttled(req, reply)) return reply;
    if (!(await checkPassword(actuel))) {
      recordFailure(req.ip);
      return reply.status(400).send({ error: 'Mot de passe actuel incorrect.' });
    }
    // Toutes les sessions sont fermées : les autres appareils devront se reconnecter, celui-ci reçoit une nouvelle session.
    await setPassword(nouveau);
    setCookie(reply, createSession(req.headers['user-agent']));
    return { sessions: countSessions() };
  });

  app.post('/api/auth/deconnecter-autres', async (req) => {
    deleteOtherSessions(readCookie(req)!);
    return { sessions: countSessions() };
  });
}
