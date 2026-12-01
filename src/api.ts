// Routes HTTP utilisées par l'interface.
import fs from 'node:fs';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from './config.ts';
import { apiKeyStatus, deleteApiKey, saveApiKey, testActiveKey } from './core/anthropic.ts';
import { countPendingApprovals, listApprovals, type Approval } from './core/approvals.ts';
import { MODELS } from './core/cost.ts';
import { listEvents } from './core/journal.ts';
import { createNote, deleteNote, getNote, listNotes, updateNote } from './core/notes.ts';
import { agentFilePath, agentFiles, declaredTools, getAgent, getReadyAgent, listAgents, type LoadedAgent, type ReadyAgent } from './core/registry.ts';
import { acceptApproval, cancelRun, isAgentRunning, rejectApproval, startRun } from './core/runner.ts';
import { getRun, lastRun, listRuns, stats } from './core/runs.ts';
import { nextRunOf, previewSchedule, refreshSchedules } from './core/scheduler.ts';
import { getSettings, saveSettings } from './core/settings.ts';
import { listState } from './core/state.ts';
import { toToolDefinition } from './core/tools.ts';

const Id = z.object({ id: z.coerce.number().int() });
const AgentParam = z.object({ id: z.string() });

function summary(agent: LoadedAgent) {
  if (!agent.def) return { id: agent.id, name: agent.id, description: '', error: agent.error ?? 'Erreur inconnue' };
  return {
    id: agent.id,
    name: agent.def.name,
    description: agent.def.description,
    settings: getSettings(agent as ReadyAgent),
    running: isAgentRunning(agent.id),
    lastRun: lastRun(agent.id) ?? null,
    nextRun: nextRunOf(agent.id),
  };
}

export async function registerApi(app: FastifyInstance): Promise<void> {
  app.get('/healthz', async () => ({ ok: true }));

  app.get('/api/overview', async () => ({
    ...stats(),
    pendingApprovals: countPendingApprovals(),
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

  // ---- Agents
  app.get('/api/agents', async () => listAgents().map(summary));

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
    return { name, content: fs.readFileSync(agentFilePath(agent, name), 'utf8'), editable: config.sourceEditing };
  });

  app.put('/api/agents/:id/files/:name', async (req) => {
    if (!config.sourceEditing) throw forbidden('Modification du code désactivée ici : modifie le fichier dans le dépôt puis redéploie.');
    const { id, name } = z.object({ id: z.string(), name: z.string() }).parse(req.params);
    const { content } = z.object({ content: z.string() }).parse(req.body);
    const agent = getAgent(id);
    if (!agent) throw notFound(`Agent inconnu : ${id}`);
    fs.writeFileSync(agentFilePath(agent, name), content);
    // En local, node --watch redémarre le serveur quand un .ts change ; instructions.md est relu à chaque exécution.
    return { ok: true, restart: name.endsWith('.ts') };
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
      })
      .partial()
      .parse(req.body);
    if (patch.schedule) {
      const check = previewSchedule(patch.schedule);
      if ('error' in check) throw badRequest(`Planification invalide : ${check.error}`);
    }
    const settings = saveSettings(getReadyAgent(id), patch);
    refreshSchedules();
    return settings;
  });

  app.get('/api/schedule/preview', async (req) => {
    const { expression } = z.object({ expression: z.string() }).parse(req.query);
    return previewSchedule(expression);
  });

  app.post('/api/agents/:id/runs', async (req) => {
    const { id } = AgentParam.parse(req.params);
    const body = z.object({ task: z.string().optional(), dryRun: z.boolean().optional() }).parse(req.body ?? {});
    const { runId } = startRun(id, { trigger: 'manuel', task: body.task, dryRun: body.dryRun });
    return { runId };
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

  // ---- À valider
  app.get('/api/approvals', async (req) => {
    const { status } = z.object({ status: z.enum(['en_attente', 'acceptee', 'refusee', 'echec']).optional() }).parse(req.query);
    return listApprovals(status as Approval['status'] | undefined);
  });
  app.post('/api/approvals/:id/accept', async (req) => {
    await acceptApproval(Id.parse(req.params).id);
    return { ok: true };
  });
  app.post('/api/approvals/:id/reject', async (req) => {
    rejectApproval(Id.parse(req.params).id);
    return { ok: true };
  });
}

const httpError = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
const notFound = (message: string) => httpError(404, message);
const badRequest = (message: string) => httpError(400, message);
const forbidden = (message: string) => httpError(403, message);
