// Lance une exécution : prépare le contexte (ctx) passé au harnais de l'agent, enregistre tout dans le journal,
// et gère la fin (résultat, erreur, annulation). Exécute aussi les actions acceptées dans « À valider ».
import fs from 'node:fs';
import path from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { decideApproval, getApproval } from './approvals.ts';
import { recordEvent } from './journal.ts';
import { notesFor } from './notes.ts';
import { getReadyAgent } from './registry.ts';
import { addUsage, finishRun, getRun, insertRun, type Run } from './runs.ts';
import { getSettings } from './settings.ts';
import { stateFor } from './state.ts';
import { executeToolCalls, stringify, toToolDefinition } from './tools.ts';
import { resolveAgentTools } from './toolsources.ts';
import type { AgentContext, BetaMessage, ClaudeParams, ToolContext, Trigger } from './types.ts';

/** L'appel réel à l'API. Remplaçable (les tests passent une fausse fonction pour ne rien dépenser). */
export type ClaudeCall = (params: ClaudeParams, signal: AbortSignal) => Promise<BetaMessage>;

let client: Anthropic | undefined;
export const callClaude: ClaudeCall = (params, signal) => {
  // Le SDK lit ANTHROPIC_API_KEY dans l'environnement (.env en local, Secret sur le serveur).
  client ??= new Anthropic();
  return client.beta.messages.create(params, { signal });
};

const running = new Map<number, { agentId: string; controller: AbortController }>();

export interface StartOptions {
  trigger: Trigger;
  /** Si vide : la tâche par défaut de l'agent (réglages). */
  task?: string;
  /** Simulation : les outils d'écriture et à valider ne sont pas exécutés. */
  dryRun?: boolean;
  claudeCall?: ClaudeCall;
}

export function startRun(agentId: string, options: StartOptions): { runId: number; done: Promise<Run> } {
  const agent = getReadyAgent(agentId);
  const settings = getSettings(agent);
  // Outils du harnais + outils ajoutés depuis l'interface, figés pour toute l'exécution.
  const tools = resolveAgentTools(agent);
  const task = options.task?.trim() || settings.task;
  const dryRun = options.dryRun ?? false;
  const runId = insertRun({ agentId, trigger: options.trigger, task, dryRun });
  const controller = new AbortController();
  running.set(runId, { agentId, controller });

  const call = options.claudeCall ?? callClaude;
  const toolContext: ToolContext = {
    agentId,
    runId,
    notes: notesFor(agentId),
    state: stateFor(agentId),
    log: (message, data) => recordEvent(runId, 'log', message, data),
  };
  let requests = 0;

  const ctx: AgentContext = {
    ...toolContext,
    agent: { id: agentId, name: agent.def.name, dir: agent.dir },
    run: { id: runId, trigger: options.trigger, dryRun },
    task,
    settings,
    signal: controller.signal,
    instructions: () => readIfExists(path.join(agent.dir, 'instructions.md')),
    async claude(params) {
      requests++;
      recordEvent(runId, 'requete_claude', `Requête n°${requests} → ${params.model}`, params);
      const started = performance.now();
      const response = await call(params, controller.signal);
      const ms = Math.round(performance.now() - started);
      addUsage(runId, response.model, response.usage);
      recordEvent(runId, 'reponse_claude', `Réponse n°${requests} : ${response.stop_reason} (${(ms / 1000).toFixed(1)} s)`, {
        model: response.model,
        stop_reason: response.stop_reason,
        stop_details: response.stop_details,
        content: response.content,
        usage: response.usage,
        duration_ms: ms,
        request_id: (response as { _request_id?: string | null })._request_id ?? null,
      });
      return response;
    },
    toolDefinitions: () => tools.map(toToolDefinition),
    runTools: (content) =>
      executeToolCalls(content, { tools, runId, dryRun, signal: controller.signal, toolContext }),
  };

  const done = (async (): Promise<Run> => {
    recordEvent(runId, 'debut', `${agent.def.name} : ${TRIGGER_LABEL[options.trigger]}${dryRun ? ' (simulation)' : ''}`, {
      task,
      settings,
      dryRun,
    });
    try {
      const result = await agent.def.run(ctx);
      finishRun(runId, 'termine', result ?? null, null);
      recordEvent(runId, 'fin', 'Terminé', { result: result ?? null });
    } catch (error) {
      const aborted = controller.signal.aborted;
      const message = aborted ? 'Arrêté à la demande' : explain(error);
      finishRun(runId, aborted ? 'annule' : 'erreur', null, message);
      recordEvent(runId, 'erreur', message, { stack: error instanceof Error ? error.stack : String(error) });
    } finally {
      running.delete(runId);
    }
    return getRun(runId)!;
  })();

  return { runId, done };
}

export function cancelRun(runId: number): boolean {
  const entry = running.get(runId);
  entry?.controller.abort();
  return !!entry;
}

export function isRunning(runId: number): boolean {
  return running.has(runId);
}

export function isAgentRunning(agentId: string): boolean {
  return [...running.values()].some((entry) => entry.agentId === agentId);
}

/** Exécute une action en attente que tu viens d'accepter, avec les paramètres que l'agent avait demandés. */
export async function acceptApproval(id: number): Promise<void> {
  const approval = getApproval(id);
  if (!approval || approval.status !== 'en_attente') throw new Error(`Demande n°${id} introuvable ou déjà traitée`);
  const runId = approval.run_id;
  try {
    const agent = getReadyAgent(approval.agent_id);
    const tool = resolveAgentTools(agent).find((t) => t.name === approval.tool);
    if (!tool) throw new Error(`L'agent n'a plus d'outil ${approval.tool}`);
    const toolContext: ToolContext = {
      agentId: agent.id,
      runId,
      notes: notesFor(agent.id),
      state: stateFor(agent.id),
      log: (message, data) => runId !== null && recordEvent(runId, 'log', message, data),
    };
    const result = stringify(await tool.run(tool.input.parse(approval.input), toolContext));
    decideApproval(id, 'acceptee', result);
    if (runId !== null) recordEvent(runId, 'validation', `Demande n°${id} acceptée et exécutée`, { result });
  } catch (error) {
    const message = explain(error);
    decideApproval(id, 'echec', message);
    if (runId !== null) recordEvent(runId, 'validation', `Demande n°${id} acceptée mais en échec`, { error: message });
    throw error;
  }
}

export function rejectApproval(id: number): void {
  const approval = getApproval(id);
  if (!approval || approval.status !== 'en_attente') throw new Error(`Demande n°${id} introuvable ou déjà traitée`);
  decideApproval(id, 'refusee', null);
  if (approval.run_id !== null) recordEvent(approval.run_id, 'validation', `Demande n°${id} refusée`);
}

const TRIGGER_LABEL: Record<Trigger, string> = {
  manuel: 'lancé depuis l’interface',
  planifie: 'lancé par la planification',
  cli: 'lancé en ligne de commande',
  test: 'test',
};

function readIfExists(file: string): string {
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
}

function explain(error: unknown): string {
  if (error instanceof Anthropic.AuthenticationError) return 'Clé API refusée : vérifie ANTHROPIC_API_KEY.';
  if (error instanceof Anthropic.APIError) return `API Claude (${error.status ?? 'réseau'}) : ${error.message}`;
  if (error instanceof Error && /resolve authentication method/i.test(error.message)) {
    return 'Clé API manquante : ajoute ANTHROPIC_API_KEY dans .env (en local) ou dans le Secret agents-env (sur le serveur).';
  }
  return error instanceof Error ? error.message : String(error);
}
