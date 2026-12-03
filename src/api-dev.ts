// Routes de la section Développement : l'abonnement Claude Code, GitHub, les projets (agents au harnais « Claude Code »
// et leur dépôt) et les serveurs SSH. Plus /mcp/execution, le pont par lequel Claude Code appelle les outils de Hive
// pendant une exécution (sans session : avec le secret de l'exécution, voir src/core/pont-mcp.ts).
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import {
  claudeCodeToken,
  forgetClaudeCodeToken,
  getClaudeCodeSettings,
  getUsage,
  overLimit,
  saveClaudeCodeSettings,
  saveClaudeCodeToken,
  sonderAbonnement,
} from './core/claude-code.ts';
import { branchesHiveSurGithub, forgetGithubToken, githubAccount, githubToken, listGithubRepos, pullRequestsHive, saveGithubToken } from './core/github.ts';
import { espacePret, vueDepot } from './core/espaces.ts';
import { explicationPublication, publierBranche } from './core/publication.ts';
import { deLaBoucleLocale } from './api-auth.ts';
import { contenuMcp, pontPour } from './core/pont-mcp.ts';
import { versionClaude } from './core/lanceur.ts';
import {
  advisorDe,
  choisirAdvisor,
  choisirDeploiement,
  choisirPublication,
  choisirVerification,
  connecterDepot,
  deploiementDe,
  depotDe,
  listProjets,
  oublierEspace,
  verificationDe,
} from './core/projets.ts';
import { deleteAgent, getAgent } from './core/registry.ts';
import { isAgentRunning, isRunning, startRun } from './core/runner.ts';
import {
  compterTickets,
  creerTicket,
  deplacerTicket,
  getTicket,
  listTickets,
  modifierTicket,
  ordonnerTicket,
  recupererTickets,
  repondreTicket,
  STATUTS,
  relierPublication,
  supprimerTicket,
  ticketsFusionnes,
} from './core/tickets.ts';
import { lastRun } from './core/runs.ts';
import { nextRunOf } from './core/scheduler.ts';
import { createServeur, deleteServeur, listServeurs, testerServeur, updateServeur } from './core/serveurs.ts';

const Id = z.object({ id: z.coerce.number().int() });

/** Un agent au harnais « Claude Code », ou une 404. */
function projetOu404(id: string) {
  const agent = getAgent(id);
  if (!agent?.def || agent.harness !== 'claude-code') throw Object.assign(new Error(`Pas un projet : ${id}`), { statusCode: 404 });
  return agent;
}

const AgentId = z.object({ id: z.string().min(1) });

const ServeurInput = z.object({
  name: z.string().trim().min(1).max(40),
  host: z.string().trim().min(1).max(253),
  port: z.number().int().min(1).max(65535).default(22),
  username: z.string().trim().min(1).max(64),
  mode: z.enum(['accord', 'auto']).default('accord'),
  // Absent : limité à la création, inchangé à la modification.
  acces: z.enum(['limite', 'complet']).optional(),
});

/** La version de Claude Code (ici, ou dans le conteneur du lanceur) ; gardée une fois trouvée, redemandée sinon. */
let installe: string | null = null;
const claudeInstalle = async () => (installe ??= await versionClaude());

/** Le compte GitHub du jeton, gardé en mémoire (relu après un changement de jeton, ou après un échec). */
let compte: Promise<string | null> | undefined;
const compteGithub = () =>
  (compte ??= githubAccount().catch(() => {
    compte = undefined;
    return null;
  }));

async function vue() {
  const projets = await listProjets();
  const usage = getUsage();
  return {
    abonnement: {
      token: Boolean(claudeCodeToken()),
      installe: await claudeInstalle(),
      settings: getClaudeCodeSettings(),
      usage,
      depasse: overLimit(usage),
    },
    github: { connecte: Boolean(githubToken()), compte: githubToken() ? await compteGithub() : null },
    projets: projets.map((p) => ({
      ...p,
      running: isAgentRunning(p.agentId),
      lastRun: lastRun(p.agentId) ?? null,
      nextRun: nextRunOf(p.agentId),
      tickets: compterTickets(p.agentId),
    })),
    serveurs: listServeurs(),
  };
}

export async function registerDevApi(app: FastifyInstance): Promise<void> {
  app.get('/api/dev', async () => vue());

  // ---- L'abonnement Claude Code
  app.put('/api/dev/abonnement/token', async (req) => {
    saveClaudeCodeToken(z.object({ token: z.string().min(1).max(500) }).parse(req.body).token);
    return vue();
  });
  app.delete('/api/dev/abonnement/token', async () => {
    forgetClaudeCodeToken();
    return vue();
  });
  app.put('/api/dev/abonnement', async (req) => {
    saveClaudeCodeSettings(
      z.object({ weekLimit: z.number().int().min(1).max(100), sessionLimit: z.number().int().min(1).max(100).nullable() }).partial().parse(req.body),
    );
    return vue();
  });
  app.post('/api/dev/abonnement/actualiser', async () => {
    await sonderAbonnement();
    return vue();
  });

  // ---- GitHub
  app.put('/api/dev/github', async (req) => {
    const login = await saveGithubToken(z.object({ token: z.string().min(1).max(500) }).parse(req.body).token);
    compte = Promise.resolve(login);
    return vue();
  });
  app.delete('/api/dev/github', async () => {
    forgetGithubToken();
    compte = undefined;
    return vue();
  });
  app.get('/api/dev/github/depots', async () => listGithubRepos());

  // ---- Les projets
  app.post('/api/dev/projets', async (req) => {
    const input = z.object({ repo: z.string().regex(/^[\w.-]+\/[\w.-]+$/, 'Dépôt attendu sous la forme propriétaire/nom'), name: z.string().max(60).optional() }).parse(req.body);
    const id = await connecterDepot(input);
    return { id, ...(await vue()) };
  });
  // La page d'un projet : l'agent, son dépôt, l'état de son espace de travail. Rien ici n'appelle GitHub (relu souvent).
  app.get('/api/dev/projets/:id', async (req) => {
    const projet = projetOu404(AgentId.parse(req.params).id);
    const running = isAgentRunning(projet.id);
    recupererTickets(projet.id, isRunning);
    return {
      id: projet.id,
      name: projet.def!.name,
      depot: depotDe(projet.id),
      verification: verificationDe(projet.id),
      deploiement: deploiementDe(projet.id),
      // De quoi choisir le serveur du déploiement (et dire s'il demande ton accord).
      serveurs: listServeurs().map(({ id, name, mode }) => ({ id, name, mode })),
      advisor: advisorDe(projet.id),
      running,
      lastRun: lastRun(projet.id) ?? null,
      nextRun: nextRunOf(projet.id),
      vue: await vueDepot(projet.id, running),
      tickets: listTickets(projet.id),
    };
  });

  // Traiter des tickets : le premier, les N premiers, ceux choisis, ou tous (jusqu'au seuil de l'abonnement). La tâche
  // est écrite en clair (« Traiter les tickets : 3 premiers ») : on la retrouve dans l'historique, et un horaire ou un
  // scénario peut donner la même.
  app.post('/api/dev/projets/:id/traiter', async (req) => {
    const projet = projetOu404(AgentId.parse(req.params).id);
    const choix = z
      .discriminatedUnion('mode', [
        z.object({ mode: z.literal('tous') }),
        z.object({ mode: z.literal('nombre'), nombre: z.number().int().min(1).max(50) }),
        z.object({ mode: z.literal('liste'), ids: z.array(z.number().int()).min(1).max(50) }),
      ])
      .parse(req.body);
    if (isAgentRunning(projet.id)) throw Object.assign(new Error('Claude Code travaille déjà sur ce projet.'), { statusCode: 409 });
    const task =
      choix.mode === 'tous'
        ? 'Traiter les tickets : tous'
        : choix.mode === 'nombre'
          ? `Traiter les tickets : ${choix.nombre} premier${choix.nombre > 1 ? 's' : ''}`
          : `Traiter les tickets ${choix.ids.map((id) => `n°${id}`).join(', ')}`;
    return { runId: startRun(projet.id, { trigger: 'manuel', task }).runId };
  });

  // ---- Les tickets d'un projet
  const TicketId = z.object({ id: z.coerce.number().int() });
  const TicketInput = z.object({ titre: z.string().trim().min(1).max(200), description: z.string().max(20_000).optional() });
  app.post('/api/dev/projets/:id/tickets', async (req) => {
    const projet = projetOu404(AgentId.parse(req.params).id);
    return creerTicket(projet.id, TicketInput.parse(req.body));
  });
  app.put('/api/dev/tickets/:id', async (req) => modifierTicket(TicketId.parse(req.params).id, TicketInput.partial().parse(req.body)));
  app.post('/api/dev/tickets/:id/deplacer', async (req) => {
    const { statut, ou } = z.object({ statut: z.enum(STATUTS), ou: z.enum(['debut', 'fin']).default('fin') }).parse(req.body);
    return deplacerTicket(TicketId.parse(req.params).id, statut, ou);
  });
  app.post('/api/dev/tickets/:id/ordre', async (req) => {
    const { sens } = z.object({ sens: z.enum(['haut', 'bas']) }).parse(req.body);
    return ordonnerTicket(TicketId.parse(req.params).id, sens);
  });
  app.post('/api/dev/tickets/:id/repondre', async (req) => {
    const { reponse } = z.object({ reponse: z.string().trim().min(1).max(10_000) }).parse(req.body);
    return repondreTicket(TicketId.parse(req.params).id, reponse);
  });
  app.delete('/api/dev/tickets/:id', async (req) => {
    const { id } = TicketId.parse(req.params);
    if (!getTicket(id)) throw Object.assign(new Error(`Ticket n°${id} introuvable`), { statusCode: 404 });
    supprimerTicket(id);
    return { ok: true };
  });
  // Après le travail : pull request (tu relis), fusion automatique (Hive fusionne la PR), ou directement sur main.
  app.put('/api/dev/projets/:id/publication', async (req) => {
    const projet = projetOu404(AgentId.parse(req.params).id);
    const { mode } = z.object({ mode: z.enum(['pr', 'fusion', 'main']) }).parse(req.body);
    return choisirPublication(projet.id, mode);
  });
  // La vérification du projet : la commande que Hive lance lui-même après le travail (vide : aucune).
  app.put('/api/dev/projets/:id/verification', async (req) => {
    const projet = projetOu404(AgentId.parse(req.params).id);
    const { commande } = z.object({ commande: z.string().max(1000).nullable() }).parse(req.body);
    return { verification: choisirVerification(projet.id, commande) };
  });
  // Le déploiement : la commande que Hive lance sur un serveur quand le travail arrive dans la branche principale (null : aucun).
  app.put('/api/dev/projets/:id/deploiement', async (req) => {
    const projet = projetOu404(AgentId.parse(req.params).id);
    const { deploiement } = z.object({ deploiement: z.object({ serveur: z.number().int(), commande: z.string().max(1000) }).nullable() }).parse(req.body);
    return { deploiement: choisirDeploiement(projet.id, deploiement) };
  });
  // L'advisor : Claude Code consulte Fable quand il le juge utile (décoché par défaut).
  app.put('/api/dev/projets/:id/advisor', async (req) => {
    const projet = projetOu404(AgentId.parse(req.params).id);
    const { actif } = z.object({ actif: z.boolean() }).parse(req.body);
    return { advisor: choisirAdvisor(projet.id, actif) };
  });
  // Ce que GitHub sait des branches de Hive : publiées ou non, et leurs pull requests. Sur demande.
  app.get('/api/dev/projets/:id/github', async (req) => {
    const projet = projetOu404(AgentId.parse(req.params).id);
    const depot = depotDe(projet.id);
    if (!depot || !githubToken()) return { branches: [], prs: [], disponible: false };
    const [branches, prs] = await Promise.all([branchesHiveSurGithub(depot.repo), pullRequestsHive(depot.repo)]);
    // Une pull request fusionnée : son ticket « À valider » passe « Fini ».
    const finis = ticketsFusionnes(projet.id, prs.filter((pr) => pr.etat === 'fusionnee').map((pr) => pr.numero));
    return { branches, prs, disponible: true, finis };
  });
  // Publier une branche restée dans l'espace de travail (une publication ratée, un jeton corrigé depuis).
  app.post('/api/dev/projets/:id/publier', async (req) => {
    const projet = projetOu404(AgentId.parse(req.params).id);
    const { branche } = z.object({ branche: z.string().regex(/^hive\/[\w.\/-]+$/, 'Seulement une branche de Hive (hive/…)') }).parse(req.body);
    if (isAgentRunning(projet.id)) throw Object.assign(new Error('Claude Code travaille sur ce projet : réessaie quand il aura fini.'), { statusCode: 409 });
    const depot = depotDe(projet.id);
    const jeton = githubToken();
    if (!depot || !jeton) throw Object.assign(new Error(depot ? 'Ajoute d’abord ton jeton GitHub.' : 'Ce projet n’est pas relié à GitHub.'), { statusCode: 400 });
    if (!espacePret(projet.id)) throw Object.assign(new Error('Pas d’espace de travail pour ce projet.'), { statusCode: 400 });
    try {
      const pr = await publierBranche(projet.id, { repo: depot.repo, defaultBranch: depot.defaultBranch, token: jeton }, branche, {
        titre: branche,
        corps: `Branche ${branche}, publiée depuis Hive (projet ${projet.def!.name}).`,
      });
      // La branche d'un ticket : il reçoit sa pull request (et passe « À valider » s'il était bloqué sur la publication).
      relierPublication(projet.id, branche, pr);
      return pr;
    } catch (error) {
      throw Object.assign(new Error(explicationPublication(error)), { statusCode: 400 });
    }
  });

  // Retire le projet : l'agent, ses réglages et son espace de travail (les branches non poussées avec). GitHub n'est pas touché.
  app.delete('/api/dev/projets/:id', async (req) => {
    const { id } = AgentId.parse(req.params);
    if (getAgent(id)?.harness !== 'claude-code') throw Object.assign(new Error(`Pas un projet : ${id}`), { statusCode: 404 });
    if (isAgentRunning(id)) throw Object.assign(new Error('Il travaille en ce moment : arrête-le d’abord.'), { statusCode: 409 });
    await deleteAgent(id);
    oublierEspace(id);
    return vue();
  });

  // ---- Les serveurs
  app.post('/api/dev/serveurs', async (req) => {
    const serveur = createServeur(ServeurInput.parse(req.body));
    return { id: serveur.id, ...(await vue()) };
  });
  app.put('/api/dev/serveurs/:id', async (req) => {
    updateServeur(Id.parse(req.params).id, ServeurInput.parse(req.body));
    return vue();
  });
  app.delete('/api/dev/serveurs/:id', async (req) => {
    deleteServeur(Id.parse(req.params).id);
    return vue();
  });
  app.post('/api/dev/serveurs/:id/tester', async (req) => testerServeur(Id.parse(req.params).id));

  // ---- Le pont MCP : un serveur MCP sans état par requête, pour l'exécution que désigne le secret.
  app.post('/mcp/execution', async (req, reply) => {
    // Claude Code tourne sur la même machine (ou dans le même pod) : d'ailleurs, la route n'existe pas.
    if (!deLaBoucleLocale(req)) return reply.status(404).send({ error: 'Introuvable.' });
    const pont = pontPour(req.headers.authorization);
    if (!pont) return reply.status(401).send({ error: 'Pont fermé ou secret inconnu.' });
    const server = new Server({ name: 'hive', version: '1.0.0' }, { capabilities: { tools: {}, logging: {} } });
    server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: pont.outils }));
    server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
      // Un outil peut attendre ta réponse pendant des heures : un message toutes les 30 s garde la connexion vivante
      // (un client HTTP abandonne une réponse muette au bout de quelques minutes).
      // Une progression si le client a donné un jeton pour cet appel (elle compte comme activité), un message sinon.
      const jeton = request.params._meta?.progressToken;
      let tours = 0;
      const battement = setInterval(() => {
        tours++;
        const notification =
          jeton !== undefined
            ? { method: 'notifications/progress' as const, params: { progressToken: jeton, progress: tours, message: 'Toujours en cours…' } }
            : { method: 'notifications/message' as const, params: { level: 'info' as const, logger: 'hive', data: 'Toujours en cours…' } };
        void extra.sendNotification(notification).catch(() => undefined);
      }, 30_000);
      try {
        return contenuMcp(await pont.executer(request.params.name, request.params.arguments ?? {}));
      } catch (error) {
        return { content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }], isError: true };
      } finally {
        clearInterval(battement);
      }
    });
    // En flux (SSE) : la réponse commence tout de suite, le résultat arrive quand l'outil a fini.
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    reply.hijack();
    reply.raw.on('close', () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req.raw, reply.raw, req.body);
  });
  // Pas de flux d'événements ni de session : seulement des requêtes POST.
  for (const method of ['GET', 'DELETE'] as const) {
    app.route({ method, url: '/mcp/execution', handler: async (_req, reply) => reply.status(405).header('allow', 'POST').send({ error: 'POST seulement.' }) });
  }
}
