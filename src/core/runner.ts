// Lance une exécution : prépare le contexte (ctx) passé au harnais de l'agent, enregistre tout dans le journal,
// et gère la fin (résultat, erreur, annulation). Exécute aussi les actions acceptées dans « À valider ».
import fs from 'node:fs';
import path from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { anthropicClient } from './anthropic.ts';
import { decideApproval, getApproval } from './approvals.ts';
import { budgetReached, budgetStatus } from './budget.ts';
import { saveAttachments } from './attachments.ts';
import { conversationFor, touchConversation } from './conversations.ts';
import { recordEvent } from './journal.ts';
import { askUser } from './questions.ts';
import { ajouterRetour, notesFor } from './notes.ts';
import { getAgent, getReadyAgent } from './registry.ts';
import { addUsage, finishRun, getRun, insertRun, type Run } from './runs.ts';
import { getSettings } from './settings.ts';
import { stateFor } from './state.ts';
import { accessChoices, executeToolCalls, stringify, toToolDefinition } from './tools.ts';
import { checkFileName, MAX_RUN_FILE_BYTES, purgeIfSettled, saveRunFile } from './run-files.ts';
import { resolveAgentTools } from './toolsources.ts';
import type { AgentContext, AnyTool, Attachment, BetaMessage, ClaudeParams, Effort, MailLock, ToolAccess, ToolContext, Trigger } from './types.ts';
import { textOf } from '../sdk.ts';

/**
 * L'appel réel à l'API. Remplaçable (les tests passent une fausse fonction pour ne rien dépenser). Avec onText, la
 * réponse arrive en flux, et onText reçoit le texte déjà écrit à chaque morceau.
 */
export type ClaudeCall = (params: ClaudeParams, signal: AbortSignal, onText?: (text: string) => void) => Promise<BetaMessage>;

export const callClaude: ClaudeCall = async (params, signal, onText) => {
  // Clé saisie dans Réglages (coffre), sinon ANTHROPIC_API_KEY.
  const client = anthropicClient();
  if (!onText) return client.beta.messages.create(params, { signal });
  const stream = client.beta.messages.stream(params, { signal });
  stream.on('streamEvent', (_event, snapshot) => onText(textOf(snapshot)));
  const message = await stream.finalMessage();
  // Comme une réponse d'un seul bloc : l'identifiant de la requête, que le journal garde.
  return Object.assign(message, { _request_id: stream.request_id ?? null });
};

const running = new Map<number, { agentId: string; controller: AbortController }>();

/**
 * Le texte qu'écrit en ce moment une exécution du chat (la réponse en flux), que la page Chat affiche avant la fin.
 * Celui de la requête en cours : une nouvelle requête (après des outils) repart de zéro.
 */
const writing = new Map<number, string>();
export const textInProgress = (runId: number): string | null => writing.get(runId) || null;

export interface StartOptions {
  trigger: Trigger;
  /** Si vide : la tâche par défaut de l'agent (réglages). */
  task?: string;
  /**
   * Ajouté à la tâche que reçoit le harnais, sans devenir la tâche de l'exécution (affichée partout) : par exemple le
   * résultat d'outil qui a déclenché un lancement sur nouveauté. Gardé dans le journal (événement de début).
   */
  extra?: string;
  /** Simulation : les outils d'écriture et à valider ne sont pas exécutés. */
  dryRun?: boolean;
  claudeCall?: ClaudeCall;
  /** Le message vient du chat : l'agent reçoit la conversation (ctx.conversation). */
  conversationId?: number;
  /** Les fichiers joints au message du chat, déjà envoyés à l'API Files (ctx.attachments). */
  attachments?: Attachment[];
  /** Tâche confiée par une autre exécution (délégation). */
  parentRunId?: number;
  /** Nombre de délégations en chaîne jusqu'ici (0 pour une exécution lancée par toi). */
  depth?: number;
  /** Étape d'un scénario : l'exécution du scénario, l'id de l'étape, et l'élément traité (pour chaque). */
  scenario?: { runId: number; step: string; item?: number };
  /** Outils ajoutés pour cette exécution seulement (le scénario : choisir la suite, transmettre une liste). */
  extraTools?: AnyTool[];
  /** Vérifié avant chaque requête à Claude, comme le plafond de l'agent : un message arrête l'exécution. */
  limit?: () => string | null;
  /** Les fichiers déposés au lancement (formulaire de Courrier) : des fichiers de l'exécution, effacés à la fin. */
  files?: Array<{ name: string; mediaType: string; data: Buffer }>;
  /**
   * Le niveau d'accès de certains outils pour ce lancement seulement, choisi par toi (« valider avant envoi ») : il
   * remplace celui de l'agent s'il est possible pour l'outil.
   */
  accessOverrides?: Partial<Record<string, ToolAccess>>;
  /** Ce que l'envoi de mails accepte pour ce lancement (formulaire de Courrier). */
  mailLock?: MailLock;
  /** L'effort pour ce lancement seulement, à la place de celui de l'agent (la conversation vocale : répondre vite). */
  effort?: Effort;
}

/** Au-delà, un agent ne peut plus confier de tâche : évite qu'ils se renvoient la balle sans fin. */
const MAX_DELEGATION_DEPTH = 2;

/**
 * Dire qu'une tâche n'a pas pu être faite : l'exécution finit « Erreur », avec cette raison, et garde le compte rendu de
 * l'agent (sinon, un agent qui explique poliment son échec finirait « Terminé »). Pas dans le chat (il le dit dans sa
 * réponse), ni pour Claude Code (ses tickets ont « Bloqué », et un échec au lancement finit déjà en erreur).
 */
function failTool(onFail: (reason: string) => void): AnyTool {
  return {
    name: 'tache_non_faite',
    description:
      'Signale que tu n’as pas pu faire ta tâche : un outil indispensable en panne ou refusé, une information ou un accès qui manque. ' +
      'L’exécution sera marquée « Erreur » avec cette raison, et l’utilisateur prévenu ; ta réponse finale reste ton compte rendu. ' +
      'Appelle-le une seule fois, juste avant ta réponse finale. Pas pour un outil qui échoue puis marche au nouvel essai, ni quand la tâche ' +
      'est faite sans rien trouver (« rien de nouveau aujourd’hui » est une réussite), ni quand une partie seulement manque et que le reste est fait.',
    input: z.object({ raison: z.string().min(1).max(300).describe('Ce qui t’a empêché de faire la tâche, en une phrase') }),
    access: 'lecture',
    needsRun: true,
    run: ({ raison }: { raison: string }) => {
      onFail(raison);
      return 'Noté : l’exécution sera marquée « Erreur ». Termine maintenant par ton compte rendu (ce qui s’est passé, ce qu’il faudrait pour réussir).';
    },
  };
}

export function startRun(agentId: string, options: StartOptions): { runId: number; done: Promise<Run> } {
  const agent = getReadyAgent(agentId);
  const settings = { ...getSettings(agent), ...(options.effort ? { effort: options.effort } : {}) };
  // Outils du harnais + outils ajoutés depuis l'interface, figés pour toute l'exécution.
  // Un outil ajouté par le scénario passe devant un outil de l'agent du même nom (il n'y en a qu'un par nom pour l'API).
  // Une tâche que l'agent déclare non faite (outil tache_non_faite) : la raison, pour finir en erreur.
  let failure: string | null = null;
  const extra = [
    ...(options.extraTools ?? []),
    ...(options.trigger !== 'chat' && agent.harness !== 'claude-code' ? [failTool((reason) => (failure = reason))] : []),
  ];
  const overrides = options.accessOverrides ?? {};
  const tools = [...resolveAgentTools(agent).filter((t) => !extra.some((e) => e.name === t.name)), ...extra].map((tool) => {
    const access = overrides[tool.name];
    return access && accessChoices(tool).includes(access) ? { ...tool, access } : tool;
  });
  // Les fichiers déposés sont vérifiés avant de créer l'exécution : pas d'exécution fantôme pour un nom refusé.
  for (const file of options.files ?? []) {
    checkFileName(file.name);
    if (file.data.length > MAX_RUN_FILE_BYTES) throw new Error(`${file.name} est trop gros : 10 Mo au plus.`);
  }
  const task = options.task?.trim() || settings.task;
  const dryRun = options.dryRun ?? false;
  const depth = options.depth ?? 0;
  // Lue avant l'insertion : une conversation inconnue arrête tout de suite, sans exécution fantôme.
  const conversation = options.conversationId !== undefined ? conversationFor(options.conversationId) : null;
  const runId = insertRun({
    agentId,
    trigger: options.trigger,
    task,
    dryRun,
    conversationId: options.conversationId,
    parentRunId: options.parentRunId,
    scenario: options.scenario,
  });
  const attachments = options.attachments ?? [];
  saveAttachments(runId, attachments);
  for (const file of options.files ?? []) saveRunFile(runId, file.name, file.mediaType, file.data, 'depose');
  const controller = new AbortController();
  running.set(runId, { agentId, controller });

  const call = options.claudeCall ?? callClaude;
  const toolContext: ToolContext = {
    agentId,
    runId,
    dryRun,
    notes: notesFor(agentId),
    state: stateFor(agentId),
    log: (message, data) => recordEvent(runId, 'log', message, data),
    signal: controller.signal,
    // Confier une tâche à un autre agent : une exécution à part entière, rattachée à celle-ci. Elle hérite de la
    // simulation, et s'arrête si tu arrêtes celle-ci.
    async delegate(targetId, subTask) {
      if (targetId === agentId) throw new Error('Un agent ne peut pas se confier une tâche à lui-même.');
      if (depth >= MAX_DELEGATION_DEPTH) throw new Error('Trop de délégations en chaîne : réponds avec ce que tu as.');
      const child = startRun(targetId, {
        trigger: 'agent',
        task: subTask,
        dryRun,
        claudeCall: options.claudeCall,
        parentRunId: runId,
        depth: depth + 1,
        // Le plafond d'un scénario vaut aussi pour les tâches que ses étapes confient.
        limit: options.limit,
      });
      const target = getAgent(targetId)?.def?.name ?? targetId;
      recordEvent(runId, 'sous_execution', `Tâche confiée à ${target} (exécution n°${child.runId})`, { runId: child.runId, agentId: targetId });
      const stop = () => cancelRun(child.runId);
      controller.signal.addEventListener('abort', stop, { once: true });
      try {
        return await child.done;
      } finally {
        controller.signal.removeEventListener('abort', stop);
      }
    },
    // Te poser une question et attendre ta réponse : seulement pour une exécution qui ne bloque personne. Dans le chat,
    // la conversation attendrait des heures ; pour une tâche confiée, l'agent qui l'a confiée aussi.
    ...(options.trigger !== 'chat' && options.parentRunId === undefined
      ? { askUser: (question: string, choices: string[]) => askUser({ runId, agentId, question, choices, signal: controller.signal }) }
      : {}),
    ...(options.mailLock ? { mailLock: options.mailLock } : {}),
  };
  let requests = 0;

  const ctx: AgentContext = {
    ...toolContext,
    agent: { id: agentId, name: agent.def.name, dir: agent.dir },
    run: { id: runId, trigger: options.trigger, dryRun },
    task: options.extra ? `${task}\n\n${options.extra}` : task,
    settings,
    signal: controller.signal,
    instructions: () => readIfExists(path.join(agent.dir, 'instructions.md')),
    async claude(params) {
      // Plafond de dépenses atteint : plus aucune requête ce mois-ci (une exécution en cours s'arrête aussi).
      const budget = budgetStatus(agent);
      if (budget.over) throw new Error(budgetReached(agent, budget));
      const limited = options.limit?.();
      if (limited) throw new Error(limited);
      requests++;
      recordEvent(runId, 'requete_claude', `Requête n°${requests} → ${params.model}`, withoutBase64(params));
      const started = performance.now();
      // Seul le chat lit la réponse en flux : la page l'affiche pendant qu'elle s'écrit.
      const onText = options.conversationId !== undefined ? (text: string) => writing.set(runId, text) : undefined;
      const response = await call(params, controller.signal, onText);
      // Le texte écrit avant des outils n'est pas dans la réponse finale (le harnais garde le texte de la dernière) :
      // il quitte l'écran pendant que les outils travaillent, et la page affiche ce qu'ils font.
      if (response.stop_reason === 'tool_use') writing.delete(runId);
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
    toolDefinitions: (model = settings.model) => tools.map((tool) => toToolDefinition(tool, model)),
    conversation,
    attachments,
    runTools: (content) =>
      executeToolCalls(content, { tools, runId, dryRun, signal: controller.signal, toolContext }),
  };

  const done = (async (): Promise<Run> => {
    recordEvent(runId, 'debut', `${agent.def.name} : ${TRIGGER_LABEL[options.trigger]}${dryRun ? ' (simulation)' : ''}`, {
      task,
      ...(options.extra ? { extra: options.extra } : {}),
      settings,
      dryRun,
      ...(attachments.length > 0 ? { attachments: attachments.map((a) => a.name) } : {}),
    });
    try {
      const result = await agent.def.run(ctx);
      if (failure !== null) {
        const message = `Tâche non faite : ${failure}`;
        finishRun(runId, 'erreur', result ?? null, message);
        recordEvent(runId, 'erreur', message, { result: result ?? null });
      } else {
        finishRun(runId, 'termine', result ?? null, null);
        recordEvent(runId, 'fin', 'Terminé', { result: result ?? null });
      }
    } catch (error) {
      const aborted = controller.signal.aborted;
      const message = aborted ? 'Arrêté à la demande' : explain(error);
      finishRun(runId, aborted ? 'annule' : 'erreur', null, message);
      recordEvent(runId, 'erreur', message, { stack: error instanceof Error ? error.stack : String(error) });
    } finally {
      running.delete(runId);
      writing.delete(runId);
      // Ce qui traîne encore (une question sans réponse, un outil appelé par Claude Code juste avant d'être arrêté) :
      // annulé, pour qu'une réponse tardive ne lance rien au nom d'une exécution finie.
      controller.abort();
      if (options.conversationId !== undefined) touchConversation(options.conversationId);
    }
    // Ses fichiers sont effacés quand plus rien ne les attend (dans un scénario : à la fin du scénario).
    if (!options.scenario) purgeIfSettled(runId);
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

/**
 * Demandes acceptées dont l'action tourne encore. Leur statut ne change qu'à la fin : sans ce verrou, un second clic
 * (ou un second appareil) pendant ce temps relancerait l'action, ou la marquerait refusée alors qu'elle s'exécute.
 */
const accepting = new Set<number>();

/** Exécute une action en attente que tu viens d'accepter, avec les paramètres que l'agent avait demandés. */
export async function acceptApproval(id: number): Promise<void> {
  const approval = getApproval(id);
  if (!approval || approval.status !== 'en_attente' || accepting.has(id)) throw new Error(`Demande n°${id} introuvable ou déjà traitée`);
  accepting.add(id);
  const runId = approval.run_id;
  try {
    const agent = getReadyAgent(approval.agent_id);
    const tool = resolveAgentTools(agent).find((t) => t.name === approval.tool);
    if (!tool) throw new Error(`L'agent n'a plus d'outil ${approval.tool}`);
    const toolContext: ToolContext = {
      agentId: agent.id,
      runId,
      dryRun: false,
      notes: notesFor(agent.id),
      state: stateFor(agent.id),
      log: (message, data) => runId !== null && recordEvent(runId, 'log', message, data),
      approved: true,
    };
    const result = stringify(await tool.run(tool.input.parse(approval.input), toolContext));
    decideApproval(id, 'acceptee', result);
    if (runId !== null) recordEvent(runId, 'validation', `Demande n°${id} acceptée et exécutée`, { result });
  } catch (error) {
    const message = explain(error);
    decideApproval(id, 'echec', message);
    if (runId !== null) recordEvent(runId, 'validation', `Demande n°${id} acceptée mais en échec`, { error: message });
    throw error;
  } finally {
    accepting.delete(id);
    // La dernière décision attendue libère les fichiers de l'exécution (ou de son scénario).
    if (runId !== null) purgeIfSettled(runId);
  }
}

/**
 * Refuse une demande. Avec un motif, il s'ajoute à la note de retours de l'agent qui l'a faite, quel qu'il soit : il
 * saura pourquoi la prochaine fois. La ligne garde l'outil et ton motif, pas le résumé de l'action : écrit par l'agent,
 * il peut contenir du texte venu de l'extérieur (un mail, une page), qui n'a rien à faire dans une note épinglée.
 */
export function rejectApproval(id: number, motif?: string): void {
  const approval = getApproval(id);
  if (!approval || approval.status !== 'en_attente' || accepting.has(id)) throw new Error(`Demande n°${id} introuvable ou déjà traitée`);
  decideApproval(id, 'refusee', null);
  const agent = getAgent(approval.agent_id);
  if (motif && agent) {
    ajouterRetour({ agentId: agent.id, agentName: agent.def?.name ?? agent.id, runId: approval.run_id, quoi: `Refusé (${approval.tool})`, texte: motif });
  }
  if (approval.run_id !== null) {
    recordEvent(approval.run_id, 'validation', `Demande n°${id} refusée${motif ? ` : ${motif.replace(/\s+/g, ' ')}` : ''}`);
    purgeIfSettled(approval.run_id);
  }
}

const TRIGGER_LABEL: Record<Trigger, string> = {
  manuel: 'lancé depuis l’interface',
  planifie: 'lancé par la planification',
  nouveaute: 'lancé parce qu’il y a du nouveau',
  scenario: 'étape d’un scénario',
  webhook: 'lancé de l’extérieur (clé d’API)',
  cli: 'lancé en ligne de commande',
  test: 'test',
  chat: 'message du chat',
  agent: 'tâche confiée par un autre agent',
};

function readIfExists(file: string): string {
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
}

/**
 * La requête telle qu'on la garde dans le journal : un fichier en base64 (PDF lu par drive_lire…) y est remplacé par
 * sa taille. Sinon il serait recopié à chaque tour, et à chaque message du chat. La requête envoyée, elle, est intacte.
 */
function withoutBase64(params: ClaudeParams): unknown {
  return JSON.parse(
    JSON.stringify(params, (_key, value) =>
      value?.type === 'base64' && typeof value.data === 'string'
        ? { ...value, data: `[${value.data.length} caractères en base64, non gardés dans le journal]` }
        : value,
    ),
  );
}

function explain(error: unknown): string {
  if (error instanceof Anthropic.AuthenticationError) return 'Clé API refusée : vérifie-la dans Réglages.';
  if (error instanceof Anthropic.APIError) return `API Claude (${error.status ?? 'réseau'}) : ${error.message}`;
  if (error instanceof Error && /resolve authentication method/i.test(error.message)) {
    return 'Clé API manquante : ajoute ANTHROPIC_API_KEY dans .env (en local) ou dans le Secret agents-env (sur le serveur).';
  }
  return error instanceof Error ? error.message : String(error);
}
