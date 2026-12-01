// Point d'entrée du serveur : API + interface (web/dist une fois construite) + planification.
import fs from 'node:fs';
import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import { ZodError, z } from 'zod';
import { registerApi } from './api.ts';
import { registerChatApi } from './api-chat.ts';
import { registerPushApi } from './api-push.ts';
import { registerVoiceApi } from './api-voice.ts';
import { registerHooksApi } from './api-hooks.ts';
import { registerToolsApi } from './api-tools.ts';
import { config } from './config.ts';
import { db } from './core/db.ts';
import { closeAllClients } from './core/mcp.ts';
import { startSync, syncIfStale } from './core/mcp-registry.ts';
import { Cron } from 'croner';
import { listAgents, loadAgents } from './core/registry.ts';
import { startNotifications } from './core/notifications.ts';
import { markInterruptedRuns } from './core/runs.ts';
import { expireOrphanQuestions } from './core/questions.ts';
import { refreshSchedules } from './core/scheduler.ts';
import { startBackups } from './core/backup.ts';
import { startChains } from './core/chain.ts';

db();
markInterruptedRuns();
// Les questions restées sans réponse : le redémarrage a coupé l'exécution qui les attendait.
expireOrphanQuestions();
await loadAgents();
// Prévenir ton téléphone : actions à valider, réponses du chat, erreurs des agents planifiés.
startNotifications();
// Les agents qui s'enchaînent : à la fin d'une exécution, ceux qui sont réglés pour la suivre.
startChains();
refreshSchedules();
// Index du registre MCP : au démarrage s'il a plus d'un jour, puis chaque nuit à 4 h.
syncIfStale();
new Cron('0 4 * * *', { timezone: config.timezone, protect: true }, () => void startSync());
// Sauvegarde dans ton Google Drive chaque nuit à 3 h, si un dossier est choisi dans Réglages.
startBackups();

const app = Fastify({ logger: { level: 'warn' } });

app.setErrorHandler((error, _req, reply) => {
  if (error instanceof ZodError) return reply.status(400).send({ error: z.prettifyError(error) });
  const status = (error as { statusCode?: number }).statusCode ?? 500;
  if (status >= 500) app.log.error(error);
  return reply.status(status).send({ error: error instanceof Error ? error.message : String(error) });
});

await registerApi(app);
await registerToolsApi(app);
await registerChatApi(app);
await registerPushApi(app);
await registerVoiceApi(app);
await registerHooksApi(app);

// En production, le serveur sert aussi l'interface construite (npm run build). En local, c'est Vite (port 5173).
if (fs.existsSync(config.webDist)) {
  await app.register(fastifyStatic, { root: config.webDist });
  app.setNotFoundHandler((req, reply) =>
    // /hooks/ : rien d'autre que POST /hooks/<agent> avec sa clé (ce chemin est ouvert sans connexion).
    req.url.startsWith('/api/') || req.url.startsWith('/hooks/')
      ? reply.status(404).send({ error: 'Route inconnue' })
      : reply.sendFile('index.html'),
  );
}

await app.listen({ port: config.port, host: config.host });
const agents = listAgents();
console.log(
  `Hive : http://${config.host}:${config.port}  (${agents.length} agent(s) : ${agents.map((a) => a.id + (a.error ? ' ⚠' : '')).join(', ') || 'aucun'})`,
);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, async () => {
    await app.close();
    await closeAllClients(); // arrête aussi les serveurs MCP locaux (stdio)
    db().close();
    process.exit(0);
  });
}
