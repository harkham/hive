// Routes HTTP utilisées par l'interface.
import fs from 'node:fs';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from './config.ts';
import { apiKeyStatus, deleteApiKey, saveApiKey, testActiveKey } from './core/anthropic.ts';
import { countPendingApprovals, listApprovals, type Approval } from './core/approvals.ts';
import { answerQuestion, countPendingQuestions, listQuestions, type Question } from './core/questions.ts';
import { countUnreadNotifications } from './core/push.ts';
import { MODELS } from './core/cost.ts';
import { listEvents } from './core/journal.ts';
import { adoptNote, ajouterRetour, createNote, deleteNote, getNote, listNotes, updateNote } from './core/notes.ts';
import { CHAT_AGENT } from './api-chat.ts';
import {
  agentFilePath,
  agentFiles,
  createAgent,
  declaredTools,
  deleteAgent,
  getAgent,
  getReadyAgent,
  harnessName,
  isCode,
  listAgents,
  listHarnesses,
  roleTemplate,
  updateAgent,
  type LoadedAgent,
  type ReadyAgent,
} from './core/registry.ts';
import { acceptApproval, cancelRun, isAgentRunning, rejectApproval, startRun } from './core/runner.ts';
import { agentMonthCost, getRun, lastRun, listRuns, monthCosts, monthStart, stats } from './core/runs.ts';
import { nextRunOf, previewSchedule, refreshSchedules } from './core/scheduler.ts';
import { getSettings, saveSettings } from './core/settings.ts';
import { listState } from './core/state.ts';
import { toToolDefinition } from './core/tools.ts';
import { checkWatch, getWatchState, validateWatch, watchableTools } from './core/watch.ts';
import { backupState, clearBackupFolder, nextBackup, runBackup, setBackupFolder } from './core/backup.ts';
import { googleStatus } from './tools/google-drive.ts';
import { mediaTypeOf } from './core/shared-files.ts';
import { privacyPage } from './privacy.ts';

const Id = z.object({ id: z.coerce.number().int() });
const AgentParam = z.object({ id: z.string() });

function summary(agent: LoadedAgent) {
  const harness = { harness: agent.harness, harnessName: harnessName(agent.harness) };
  if (!agent.def) return { id: agent.id, name: agent.id, description: '', ...harness, error: agent.error ?? 'Erreur inconnue' };
  return {
    id: agent.id,
    name: agent.def.name,
    description: agent.def.description,
    ...harness,
    settings: getSettings(agent as ReadyAgent),
    spentMonth: agentMonthCost(agent.id),
    running: isAgentRunning(agent.id),
    lastRun: lastRun(agent.id) ?? null,
    nextRun: nextRunOf(agent.id),
  };
}

export async function registerApi(app: FastifyInstance): Promise<void> {
  app.get('/healthz', async () => ({ ok: true }));
  // Ouverte sans connexion (src/api-auth.ts) : Google la lit pour publier l'application OAuth.
  app.get('/confidentialite', async (_req, reply) => reply.type('text/html; charset=utf-8').send(privacyPage()));

  app.get('/api/overview', async () => ({
    ...stats(),
    pendingApprovals: countPendingApprovals(),
    pendingQuestions: countPendingQuestions(),
    unreadNotifications: countUnreadNotifications(),
    models: MODELS,
    sourceEditing: config.sourceEditing,
    timezone: config.timezone,
    apiKey: apiKeyStatus().source,
  }));

  // ---- Réglages : clé de l'API Claude (rangée dans le coffre, jamais renvoyée)
  app.get('/api/settings/anthropic', async () => apiKeyStatus());
  app.put('/api/settings/anthropic', async (req) => {
    const { apiKey } = z.object({ apiKey: z.string().min(10) }).parse(req.body);
    return saveApiKey(apiKey);
  });
  app.delete('/api/settings/anthropic', async () => deleteApiKey());
  app.post('/api/settings/anthropic/test', async () => {
    await testActiveKey();
    return { ok: true };
  });

  // ---- Agents : des données (data/agents/<id>/), créées, modifiées et supprimées ici, sans redémarrage.
  app.get('/api/agents', async () => listAgents().map(summary));

  app.get('/api/harnais', async () => ({ harnesses: listHarnesses(), roleTemplate: roleTemplate() }));

  app.post('/api/agents', async (req) => {
    const input = z
      .object({
        id: z.string().trim(),
        name: z.string().trim().min(1),
        description: z.string().trim().min(1),
        harness: z.string(),
        instructions: z.string().trim().min(1),
      })
      .parse(req.body);
    const agent = await createAgent(input);
    refreshSchedules();
    return summary(agent);
  });

  app.put('/api/agents/:id', async (req) => {
    const { id } = AgentParam.parse(req.params);
    const patch = z.object({ name: z.string().trim().min(1), description: z.string().trim().min(1) }).partial().parse(req.body);
    return summary(await updateAgent(id, patch));
  });

  app.delete('/api/agents/:id', async (req) => {
    const { id } = AgentParam.parse(req.params);
    if (id === CHAT_AGENT) throw badRequest('Hive est l’agent de la page Chat : il ne peut pas être supprimé.');
    if (isAgentRunning(id)) throw badRequest('Cet agent est en train de travailler : arrête-le ou attends la fin.');
    await deleteAgent(id);
    refreshSchedules();
    return { ok: true };
  });

  app.get('/api/agents/:id', async (req) => {
    const { id } = AgentParam.parse(req.params);
    const agent = getAgent(id);
    if (!agent) throw notFound(`Agent inconnu : ${id}`);
    return {
      ...summary(agent),
      files: agentFiles(agent),
      tools: agent.def ? declaredTools(agent.def).map((tool) => ({ ...toToolDefinition(tool), access: tool.access })) : [],
      state: listState(id),
    };
  });

  app.get('/api/agents/:id/files/:name', async (req) => {
    const { id, name } = z.object({ id: z.string(), name: z.string() }).parse(req.params);
    const agent = getAgent(id);
    if (!agent) throw notFound(`Agent inconnu : ${id}`);
    return { name, content: fs.readFileSync(agentFilePath(agent, name), 'utf8'), editable: !isCode(name) || config.sourceEditing };
  });

  app.put('/api/agents/:id/files/:name', async (req) => {
    const { id, name } = z.object({ id: z.string(), name: z.string() }).parse(req.params);
    // Le rôle de l'agent est une donnée : modifiable partout. Le code du harnais vient du dépôt : seulement en local.
    if (isCode(name) && !config.sourceEditing) throw forbidden('Modification du code désactivée ici : modifie le harnais dans le dépôt puis redéploie.');
    const { content } = z.object({ content: z.string() }).parse(req.body);
    const agent = getAgent(id);
    if (!agent) throw notFound(`Agent inconnu : ${id}`);
    fs.writeFileSync(agentFilePath(agent, name), content);
    // En local, node --watch redémarre le serveur quand un harnais change ; instructions.md est relu à chaque exécution.
    return { ok: true, restart: isCode(name) };
  });

  app.put('/api/agents/:id/settings', async (req) => {
    const { id } = AgentParam.parse(req.params);
    const patch = z
      .object({
        enabled: z.boolean(),
        schedule: z.string().trim().nullable(),
        model: z.string(),
        effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']),
        task: z.string(),
        watch: z.object({ tool: z.string(), input: z.record(z.string(), z.unknown()) }).nullable(),
        monthlyBudget: z.number().positive().max(10_000).nullable(),
      })
      .partial()
      .parse(req.body);
    if (patch.schedule) {
      const check = previewSchedule(patch.schedule);
      if ('error' in check) throw badRequest(`Planification invalide : ${check.error}`);
    }
    const agent = getReadyAgent(id);
    if (patch.watch) validateWatch(agent, patch.watch);
    const settings = saveSettings(agent, patch);
    refreshSchedules();
    return settings;
  });

  // Seulement s'il y a du nouveau : les outils que Hive peut appeler tout seul pour cet agent, et la dernière vérification.
  app.get('/api/agents/:id/watch', async (req) => {
    const agent = getReadyAgent(AgentParam.parse(req.params).id);
    return {
      state: getWatchState(agent.id),
      tools: watchableTools(agent).map((tool) => {
        const { input_schema } = toToolDefinition(tool) as { input_schema?: { properties?: Record<string, { description?: string }> } };
        return {
          name: tool.name,
          description: tool.description,
          params: Object.entries(input_schema?.properties ?? {}).map(([name, p]) => ({ name, description: p.description ?? '' })),
        };
      }),
    };
  });

  // « Vérifier maintenant » : la même vérification qu'à une échéance (elle lance l'agent s'il y a du nouveau).
  app.post('/api/agents/:id/watch/check', async (req) => checkWatch(AgentParam.parse(req.params).id));

  // Ce que chaque agent a coûté depuis le 1er du mois, face à son plafond (page Dépenses Claude).
  app.get('/api/couts', async () => {
    const costs = monthCosts();
    const agents = listAgents()
      .filter((a): a is ReadyAgent => !!a.def)
      .map((a) => ({ id: a.id, name: a.def.name, spent: costs.get(a.id)?.cost ?? 0, runs: costs.get(a.id)?.runs ?? 0, budget: getSettings(a).monthlyBudget }))
      .filter((a) => a.runs > 0 || a.budget !== null)
      .sort((a, b) => b.spent - a.spent);
    return { since: monthStart(), total: [...costs.values()].reduce((sum, c) => sum + c.cost, 0), agents };
  });

  // Sauvegarde dans un dossier Google Drive (Réglages).
  const backupView = () => ({ ...backupState(), next: nextBackup(), googleConnected: googleStatus().connected });
  app.get('/api/backup', async () => backupView());
  app.put('/api/backup/folder', async (req) => {
    const { link } = z.object({ link: z.string().trim().min(1) }).parse(req.body);
    await setBackupFolder(link);
    return backupView();
  });
  app.delete('/api/backup/folder', async () => {
    clearBackupFolder();
    return backupView();
  });
  app.post('/api/backup/run', async () => {
    await runBackup();
    return backupView();
  });

  app.get('/api/schedule/preview', async (req) => {
    const { expression } = z.object({ expression: z.string() }).parse(req.query);
    return previewSchedule(expression);
  });

  // Lancer un agent à la main. Le formulaire de Courrier y ajoute des fichiers (base64), la validation de ses mails pour
  // ce lancement, et ce que l'envoi accepte (compte, destinataires et, en texte exact, l'objet et le texte).
  app.post('/api/agents/:id/runs', { bodyLimit: 32 * 1024 * 1024 }, async (req) => {
    const { id } = AgentParam.parse(req.params);
    const body = z
      .object({
        task: z.string().optional(),
        dryRun: z.boolean().optional(),
        files: z
          .array(z.object({ name: z.string().trim().min(1).max(120), type: z.string().max(200), data: z.string() }))
          .max(10)
          .default([]),
        mailValidation: z.enum(['avec_accord', 'direct']).optional(),
        mailLock: z
          .object({
            account: z.string().optional(),
            to: z.array(z.email()).max(20).optional(),
            cc: z.array(z.email()).max(20).optional(),
            subject: z.string().optional(),
            text: z.string().optional(),
          })
          .optional(),
      })
      .parse(req.body ?? {});
    const files = body.files.map((f) => ({ name: f.name, mediaType: f.type || mediaTypeOf(f.name), data: Buffer.from(f.data, 'base64') }));
    try {
      const { runId } = startRun(id, {
        trigger: 'manuel',
        task: body.task,
        dryRun: body.dryRun,
        files,
        ...(body.mailValidation ? { accessOverrides: { mail_envoyer: body.mailValidation === 'direct' ? 'ecriture' : 'validation' } } : {}),
        ...(body.mailLock ? { mailLock: body.mailLock } : {}),
      });
      return { runId };
    } catch (error) {
      // Un nom de fichier refusé, un fichier trop gros : 400. Une erreur qui a déjà son statut le garde.
      if ((error as { statusCode?: number }).statusCode) throw error;
      throw badRequest(error instanceof Error ? error.message : String(error));
    }
  });

  // ---- Exécutions
  app.get('/api/runs', async (req) => {
    const query = z.object({ agent: z.string().optional(), limit: z.coerce.number().optional() }).parse(req.query);
    return listRuns({ agentId: query.agent, limit: query.limit });
  });

  app.get('/api/runs/:id', async (req) => {
    const { id } = Id.parse(req.params);
    const { after } = z.object({ after: z.coerce.number().default(0) }).parse(req.query);
    const run = getRun(id);
    if (!run) throw notFound(`Exécution n°${id} introuvable`);
    return { run, events: listEvents(id, after) };
  });

  app.post('/api/runs/:id/cancel', async (req) => {
    const { id } = Id.parse(req.params);
    return { cancelled: cancelRun(id) };
  });

  // Ton retour sur une exécution : ajouté à la note de retours de l'agent dans le carnet, qu'il relit à chaque exécution.
  app.post('/api/runs/:id/retour', async (req) => {
    const { id } = Id.parse(req.params);
    const { avis, texte } = z.object({ avis: z.enum(['bien', 'a_corriger']), texte: z.string().trim().min(1).max(1000) }).parse(req.body);
    const run = getRun(id);
    if (!run) throw notFound(`Exécution n°${id} introuvable`);
    const agent = getAgent(run.agent_id);
    if (!agent) throw notFound(`L’agent ${run.agent_id} n’existe plus.`);
    return ajouterRetour({ agentId: agent.id, agentName: agent.def?.name ?? agent.id, runId: id, quoi: avis === 'bien' ? 'Bien' : 'À corriger', texte });
  });

  // ---- Carnet
  // Une note que tu écris est épinglée par défaut : c'est en général une règle ou une préférence.
  // Visible par tous les agents (« global ») ou seulement par ceux choisis (« agents »).
  const NoteFields = {
    title: z.string().trim().min(1),
    content: z.string(),
    scope: z.enum(['global', 'agents']),
    agents: z.array(z.string().min(1)),
    pinned: z.boolean(),
  };
  const NoteBody = z.object({
    ...NoteFields,
    scope: NoteFields.scope.default('global'),
    agents: NoteFields.agents.default([]),
    pinned: NoteFields.pinned.default(true),
  });
  // Pour une modification, pas de valeurs par défaut : un champ absent reste tel quel.
  const NotePatch = z.object(NoteFields).partial();

  /** Refuse un agent qui n'existe pas (faute de frappe), sauf s'il était déjà là (agent supprimé depuis). */
  const checkAgents = (agents: string[] | undefined, already: string[] = []) => {
    const known = new Set([...listAgents().map((a) => a.id), ...already]);
    const unknown = (agents ?? []).filter((a) => !known.has(a));
    if (unknown.length > 0) throw httpError(400, `Agent inconnu : ${unknown.join(', ')}`);
  };

  app.get('/api/notes', async (req) => {
    const { agent } = z.object({ agent: z.string().optional() }).parse(req.query);
    return listNotes(agent);
  });
  app.post('/api/notes', async (req) => {
    const body = NoteBody.parse(req.body);
    checkAgents(body.agents);
    return createNote({ ...body, author: 'moi' });
  });
  app.put('/api/notes/:id', async (req) => {
    const { id } = Id.parse(req.params);
    const patch = NotePatch.parse(req.body);
    checkAgents(patch.agents, getNote(id)?.agents);
    return updateNote(id, patch);
  });
  app.delete('/api/notes/:id', async (req) => {
    deleteNote(Id.parse(req.params).id);
    return { ok: true };
  });
  // Une note écrite par un agent devient la tienne, épinglée.
  app.post('/api/notes/:id/adopter', async (req) => {
    const { id } = Id.parse(req.params);
    if (!getNote(id)) throw notFound(`Note n°${id} introuvable`);
    return adoptNote(id);
  });

  // ---- À valider
  app.get('/api/approvals', async (req) => {
    const { status } = z.object({ status: z.enum(['en_attente', 'acceptee', 'refusee', 'echec']).optional() }).parse(req.query);
    return listApprovals(status as Approval['status'] | undefined);
  });
  app.post('/api/approvals/:id/accept', async (req) => {
    await acceptApproval(Id.parse(req.params).id);
    return { ok: true };
  });
  // Un refus peut dire pourquoi : le motif va dans la note de retours de l'agent, qu'il relit à chaque exécution.
  app.post('/api/approvals/:id/reject', async (req) => {
    const { id } = Id.parse(req.params);
    const { motif } = z.object({ motif: z.string().trim().max(1000).optional() }).parse(req.body ?? {});
    rejectApproval(id, motif || undefined);
    return { ok: true };
  });

  // ---- Les questions des agents : ta réponse repart vers l'exécution qui l'attend.
  app.get('/api/questions', async (req) => {
    const { status } = z.object({ status: z.enum(['en_attente', 'repondue', 'expiree', 'annulee']).optional() }).parse(req.query);
    return listQuestions(status as Question['status'] | undefined);
  });
  app.post('/api/questions/:id/reponse', async (req) => {
    const { reponse } = z.object({ reponse: z.string().trim().min(1).max(2000) }).parse(req.body);
    return answerQuestion(Id.parse(req.params).id, reponse);
  });
}

const httpError = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
const notFound = (message: string) => httpError(404, message);
const badRequest = (message: string) => httpError(400, message);
const forbidden = (message: string) => httpError(403, message);
