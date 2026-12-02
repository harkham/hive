// Routes des outils : sources (paquets intégrés + MCP), catalogue, installation, connexion OAuth des serveurs MCP, coffre,
// outils par agent, Google.
import fs from 'node:fs';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from './config.ts';
import { curated } from './core/catalog.ts';
import { closeClient, deleteMcpServer, getMcpServer, ID_PATTERN, refreshTools, saveMcpServer } from './core/mcp.ts';
import { forgetFranceTravailClient, franceTravailStatus, saveFranceTravailClient, testFranceTravail } from './tools/france-travail.ts';
import { disconnectOAuth, finishOAuth, oauthStatus, saveOAuthClient, startOAuth } from './core/mcp-oauth.ts';
import { browseRegistry, startSync, syncState } from './core/mcp-registry.ts';
import { declaredTools, getAgent, getReadyAgent } from './core/registry.ts';
import { accessChoices } from './core/tools.ts';
import { connectGoogleMailAccount, getMailAccount, googleMailAddresses } from './core/mail.ts';
import { getAgentToolSettings, listSources, setAgentToolSettings } from './core/toolsources.ts';
import { deleteSecret, listSecrets, resolveTemplate, setSecret } from './core/vault.ts';
import {
  authorizationUrl,
  clearGoogleFolder,
  disconnectGoogle,
  googleStatus,
  handleCallback,
  saveGoogleClient,
  setGoogleFolder,
} from './tools/google-drive.ts';

const Access = z.enum(['lecture', 'ecriture', 'validation']);

const InstallBody = z.object({
  id: z.string().regex(ID_PATTERN, 'Identifiant : minuscules, chiffres et tirets (31 caractères au plus).'),
  name: z.string().trim().min(1),
  description: z.string().default(''),
  source: z.string().default('manuel'),
  transport: z.enum(['http', 'stdio']),
  url: z.string().url().optional(),
  command: z.string().trim().optional(),
  args: z.array(z.string()).default([]),
  fields: z
    .array(
      z.object({
        kind: z.enum(['header', 'env']),
        name: z.string().regex(/^[A-Za-z0-9_-]+$/, 'Nom d’en-tête ou de variable invalide'),
        value: z.string().default(''),
        secret: z.boolean().default(false),
        format: z.string().optional(),
      }),
    )
    .default([]),
});

export async function registerToolsApi(app: FastifyInstance): Promise<void> {
  // ---- Sources et catalogue
  app.get('/api/sources', async () => listSources());

  app.get('/api/catalog', async () => {
    const sources = new Map(listSources().map((s) => [s.id, s]));
    // Un paquet intégré est toujours là : on le dit « installé » seulement une fois prêt (ex. Drive connecté).
    return curated.map((entry) => ({
      ...entry,
      installed: entry.kind === 'integre' ? !!sources.get(entry.id)?.ready : sources.has(entry.id),
    }));
  });

  // ---- Index local du registre MCP : parcourir, trier, synchroniser
  app.get('/api/registry/browse', async (req) => {
    const query = z
      .object({
        q: z.string().optional(),
        sort: z.enum(['popularite', 'telechargements', 'recents', 'nom']).default('popularite'),
        kind: z.enum(['tous', 'distant', 'npm']).default('tous'),
        offset: z.coerce.number().int().min(0).default(0),
      })
      .parse(req.query);
    const installed = new Set(listSources().map((s) => s.details?.source));
    const result = browseRegistry(query);
    return { ...result, items: result.items.map((item) => ({ ...item, installed: installed.has(item.id) })), sync: syncState() };
  });
  app.get('/api/registry/status', async () => syncState());
  app.post('/api/registry/sync', async () => {
    void startSync();
    return syncState();
  });

  // ---- Serveurs MCP
  app.post('/api/mcp-servers', async (req) => {
    const body = InstallBody.parse(req.body);
    const existing = getMcpServer(body.id);
    const headers: Record<string, string> = {};
    const env: Record<string, string> = {};
    for (const field of body.fields) {
      const target = field.kind === 'header' ? headers : env;
      const previous = field.kind === 'header' ? existing?.headers[field.name] : existing?.env[field.name];
      if (!field.value) {
        if (previous) target[field.name] = previous; // champ laissé vide en modification : on garde l'ancienne valeur
        continue;
      }
      let value = field.value;
      if (field.secret) {
        const secretName = `mcp.${body.id}.${field.name}`;
        setSecret(secretName, field.value);
        value = `{{secret:${secretName}}}`;
      }
      target[field.name] = (field.format ?? '{{value}}').replace('{{value}}', value);
    }
    if (body.transport === 'stdio') {
      // Les dossiers de travail sous {{data}} sont créés d'avance (certains serveurs refusent un dossier absent).
      for (const template of [...body.args, ...Object.values(env)]) {
        if (template.startsWith('{{data}}/')) fs.mkdirSync(resolveTemplate(template), { recursive: true });
      }
    }
    return saveMcpServer({ ...body, headers, env });
  });

  app.post('/api/mcp-servers/:id/refresh', async (req) => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    const tools = await refreshTools(id);
    return { tools: tools.length };
  });

  app.delete('/api/mcp-servers/:id', async (req) => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    await deleteMcpServer(id);
    return { ok: true };
  });

  // ---- Connexion OAuth d'un serveur MCP distant (src/core/mcp-oauth.ts). Les secrets et les jetons ne sortent jamais.
  const httpServer = (id: string) => {
    const server = getMcpServer(id);
    if (!server) throw Object.assign(new Error(`Serveur MCP inconnu : ${id}`), { statusCode: 404 });
    if (server.transport !== 'http' || !server.url) throw Object.assign(new Error('OAuth ne concerne que les serveurs distants.'), { statusCode: 400 });
    return server;
  };
  app.get('/api/mcp-servers/:id/oauth', async (req) => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    httpServer(id);
    return oauthStatus(id);
  });
  // L'application donnée par le service (identifiant, et secret s'il y en a un).
  app.put('/api/mcp-servers/:id/oauth/client', async (req) => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    const { clientId, clientSecret } = z.object({ clientId: z.string().trim().min(1), clientSecret: z.string().trim().optional() }).parse(req.body);
    httpServer(id);
    saveOAuthClient(id, clientId, clientSecret || undefined);
    await closeClient(id);
    return oauthStatus(id);
  });
  // « Connecter » : l'adresse de la page d'accord du service, que l'interface ouvre ; ou déjà connecté.
  app.post('/api/mcp-servers/:id/oauth/start', async (req) => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    const server = httpServer(id);
    const url = await startOAuth(id, server.url!);
    if (url) return { url };
    await closeClient(id);
    await refreshTools(id).catch(() => undefined);
    return { connected: true };
  });
  app.post('/api/mcp-servers/:id/oauth/disconnect', async (req) => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    httpServer(id);
    disconnectOAuth(id);
    await closeClient(id);
    return oauthStatus(id);
  });
  // Navigation du navigateur : le service y revient après ton accord, puis on retourne sur la page Outils.
  app.get('/api/oauth/mcp/callback', async (req, reply) => {
    const { code, state, error, error_description } = z
      .object({ code: z.string().optional(), state: z.string().default(''), error: z.string().optional(), error_description: z.string().optional() })
      .parse(req.query);
    try {
      if (error || !code) throw new Error(error === 'access_denied' ? 'Connexion refusée.' : (error_description ?? error ?? 'Réponse du service incomplète.'));
      const serverId = await finishOAuth(state, code, (id) => getMcpServer(id)?.url ?? undefined);
      await closeClient(serverId);
      await refreshTools(serverId).catch(() => undefined); // une erreur reste visible sur la carte du serveur
      return reply.redirect(`${config.publicUrl}/#/outils/mcp-ok`);
    } catch (e) {
      return reply.redirect(backToTools('mcp-erreur', e));
    }
  });

  // ---- Coffre (noms seulement : les valeurs ne sortent jamais)
  app.get('/api/vault', async () => listSecrets());
  app.put('/api/vault/:name', async (req) => {
    const { name } = z.object({ name: z.string() }).parse(req.params);
    const { value } = z.object({ value: z.string().min(1) }).parse(req.body);
    setSecret(name, value);
    return { ok: true };
  });
  app.delete('/api/vault/:name', async (req) => {
    deleteSecret(z.object({ name: z.string() }).parse(req.params).name);
    return { ok: true };
  });

  // ---- Outils d'un agent
  app.get('/api/agents/:id/tools', async (req) => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    const agent = getAgent(id);
    if (!agent?.def) throw Object.assign(new Error(`Agent inconnu ou en erreur : ${id}`), { statusCode: 404 });
    return {
      // access : le niveau écrit dans le code ; celui choisi ici, s'il y en a un, est dans active (clé harnais:<nom>).
      declared: declaredTools(agent.def).map((t) => ({ name: t.name, description: t.description, access: t.access, choices: accessChoices(t) })),
      active: getAgentToolSettings(id),
      sources: listSources(),
    };
  });

  app.put('/api/agents/:id/tools', async (req) => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    const { tools } = z.object({ tools: z.array(z.object({ key: z.string(), access: Access })) }).parse(req.body);
    getReadyAgent(id);
    setAgentToolSettings(id, tools);
    return { ok: true };
  });

  // ---- France Travail (API Offres d'emploi) : ton application francetravail.io ; la clé ne ressort jamais.
  app.get('/api/francetravail/status', async () => franceTravailStatus());
  app.put('/api/francetravail/client', async (req) => {
    const { clientId, clientSecret } = z.object({ clientId: z.string().trim().min(10), clientSecret: z.string().trim().min(10) }).parse(req.body);
    saveFranceTravailClient(clientId, clientSecret);
    return { ...franceTravailStatus(), test: await testFranceTravail() };
  });
  app.post('/api/francetravail/test', async () => testFranceTravail());
  app.delete('/api/francetravail/client', async () => {
    forgetFranceTravailClient();
    return franceTravailStatus();
  });

  // ---- Google Drive
  app.get('/api/google/status', async () => googleStatus());
  app.put('/api/google/client', async (req) => {
    const { clientId, clientSecret } = z.object({ clientId: z.string().trim().min(10), clientSecret: z.string().trim().min(5) }).parse(req.body);
    saveGoogleClient(clientId, clientSecret);
    return googleStatus();
  });
  app.post('/api/google/disconnect', async () => {
    // Une adresse qui sert aussi à envoyer des mails : on oublie le jeton de Drive sans révoquer l'accès chez Google.
    const account = googleStatus().account?.toLowerCase();
    await disconnectGoogle({ revoke: !account || !googleMailAddresses().includes(account) });
    return googleStatus();
  });
  // Le dossier auquel les outils Drive sont limités.
  app.put('/api/google/folder', async (req) => {
    const { link } = z.object({ link: z.string() }).parse(req.body);
    await setGoogleFolder(link);
    return googleStatus();
  });
  app.delete('/api/google/folder', async () => {
    clearGoogleFolder();
    return googleStatus();
  });
  // Navigation du navigateur (pas un appel fetch) : redirige vers Google puis revient sur l'interface.
  app.get('/api/oauth/google/start', async (_req, reply) => {
    try {
      return reply.redirect(authorizationUrl());
    } catch (error) {
      return reply.redirect(backToTools('google-erreur', error));
    }
  });
  // Un compte mail Google (Outils → Mail) : même client OAuth et même adresse de retour que Drive.
  // ?compte=<n°> : « Reconnecter » ce compte, Google propose son adresse.
  app.get('/api/oauth/google/mail/start', async (req, reply) => {
    const { compte } = z.object({ compte: z.coerce.number().int().optional() }).parse(req.query);
    try {
      return reply.redirect(authorizationUrl('mail', compte ? getMailAccount(compte)?.from_address : undefined));
    } catch (error) {
      return reply.redirect(backToTools('google-erreur', error));
    }
  });
  app.get('/api/oauth/google/callback', async (req, reply) => {
    const { code, state, error } = z.object({ code: z.string().optional(), state: z.string().default(''), error: z.string().optional() }).parse(req.query);
    try {
      if (error || !code) throw new Error(error === 'access_denied' ? 'Connexion refusée.' : (error ?? 'Réponse de Google incomplète.'));
      const result = await handleCallback(code, state);
      if (result.purpose === 'mail') {
        const { account, reconnected } = connectGoogleMailAccount(result.email, result.refreshToken);
        const text = reconnected ? `Le compte Google ${account.from_address} est reconnecté.` : `Compte Google ajouté : ${account.from_address}.`;
        return reply.redirect(`${config.publicUrl}/#/outils/mail-ok/${encodeURIComponent(text)}`);
      }
      return reply.redirect(`${config.publicUrl}/#/outils/google-ok`);
    } catch (e) {
      return reply.redirect(backToTools('google-erreur', e));
    }
  });
}

const backToTools = (status: string, error: unknown) =>
  `${config.publicUrl}/#/outils/${status}/${encodeURIComponent(error instanceof Error ? error.message : String(error))}`;
