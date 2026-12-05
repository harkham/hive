// Le serveur web de Hive (API, appel externe, interface), sans rien démarrer d'autre : src/server.ts l'écoute, et les
// tests vérifient sur lui que chaque route est bien derrière la connexion (test/connexion.test.ts).
import fs from 'node:fs';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyStatic from '@fastify/static';
import { ZodError, z } from 'zod';
import { registerApi } from './api.ts';
import { registerAuth } from './api-auth.ts';
import { registerChatApi } from './api-chat.ts';
import { registerHooksApi } from './api-hooks.ts';
import { registerMailApi } from './api-mail.ts';
import { registerFilesApi } from './api-files.ts';
import { registerPushApi } from './api-push.ts';
import { registerScenariosApi } from './api-scenarios.ts';
import { registerServeursApi } from './api-serveurs.ts';
import { registerToolsApi } from './api-tools.ts';
import { registerVoiceApi } from './api-voice.ts';
import { config } from './config.ts';

export async function buildApp(options: { webDist?: string } = {}): Promise<FastifyInstance> {
  const webDist = options.webDist ?? config.webDist;
  // Un seul relais devant Hive (Traefik) : l'adresse du visiteur est la dernière qu'il ajoute (limite des essais).
  const app = Fastify({ logger: { level: 'warn' }, trustProxy: (_address, hop) => hop === 0 });

  app.setErrorHandler((error, _req, reply) => {
    if (error instanceof ZodError) return reply.status(400).send({ error: z.prettifyError(error) });
    const status = (error as { statusCode?: number }).statusCode ?? 500;
    if (status >= 500) app.log.error(error);
    return reply.status(status).send({ error: error instanceof Error ? error.message : String(error) });
  });

  // En premier : la connexion protège toutes les routes déclarées ensuite, sauf celles qu'elle laisse passer.
  await registerAuth(app);
  await registerApi(app);
  await registerScenariosApi(app);
  await registerToolsApi(app);
  await registerChatApi(app);
  await registerPushApi(app);
  await registerVoiceApi(app);
  await registerHooksApi(app);
  await registerMailApi(app);
  await registerFilesApi(app);
  await registerServeursApi(app);

  // En production, le serveur sert aussi l'interface construite (npm run build). En local, c'est Vite (port 5173).
  if (fs.existsSync(webDist)) {
    await app.register(fastifyStatic, { root: webDist });
    app.setNotFoundHandler((req, reply) =>
      // /hooks/ : rien d'autre que POST /hooks/<agent> avec sa clé (ce chemin est ouvert sans connexion).
      req.url.startsWith('/api/') || req.url.startsWith('/hooks/')
        ? reply.status(404).send({ error: 'Route inconnue' })
        : reply.sendFile('index.html'),
    );
  }
  return app;
}
