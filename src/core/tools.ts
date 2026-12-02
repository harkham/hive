// Passage des outils (définis avec Zod) au format de l'API, et exécution des appels d'outils de Claude.
import { z } from 'zod';
import { createApproval } from './approvals.ts';
import { recordEvent } from './journal.ts';
import type { AnyTool, BetaContentBlock, BetaToolResultBlockParam, BetaToolUnion, ToolAccess, ToolContext } from './types.ts';

/** Modèle utilisé pour afficher la définition d'un outil serveur quand aucun modèle n'est précisé (interface). */
const DISPLAY_MODEL = 'claude-opus-5-5';

const ACCESS_NOTE: Record<AnyTool['access'], string> = {
  lecture: '',
  ecriture: '',
  validation:
    "\n\nCet outil demande la validation de l'utilisateur : l'appel n'est pas exécuté tout de suite, il est mis en attente jusqu'à sa décision.",
};

/**
 * Les niveaux qu'on peut choisir pour un outil : aucun pour un outil exécuté par l'API (Hive ne peut ni le simuler ni
 * le retenir), pas « avec ton accord » pour un outil qui a besoin de l'exécution en cours (needsRun).
 */
export function accessChoices(tool: AnyTool): ToolAccess[] {
  if (tool.server) return [];
  if (tool.acts) return ['ecriture', 'validation'];
  return tool.needsRun ? ['lecture', 'ecriture'] : ['lecture', 'ecriture', 'validation'];
}

export function toToolDefinition(tool: AnyTool, model: string = DISPLAY_MODEL): BetaToolUnion {
  // Outil exécuté par l'API (recherche web…) : on envoie sa définition telle quelle.
  if (tool.server) return tool.server(model);
  const { $schema: _ignored, ...schema } = (tool.jsonSchema ?? z.toJSONSchema(tool.input)) as Record<string, unknown>;
  return {
    name: tool.name,
    description: tool.description + ACCESS_NOTE[tool.access],
    input_schema: withoutSafeIntBounds(schema) as { type: 'object' },
  };
}

/** z.number().int() ajoute des bornes ±2^53 au schéma : inutiles pour Claude, on les retire. */
function withoutSafeIntBounds(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutSafeIntBounds);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key, v]) => !((key === 'minimum' || key === 'maximum') && Math.abs(Number(v)) === Number.MAX_SAFE_INTEGER))
      .map(([key, v]) => [key, withoutSafeIntBounds(v)]),
  );
}

/**
 * Un résultat d'outil que Claude reçoit en blocs (un PDF…) plutôt qu'en texte. Partout ailleurs (journal, résultat
 * d'une validation), c'est `summary` qui le remplace : on n'y recopie pas des mégaoctets de base64.
 */
export class ToolContent {
  readonly blocks: Exclude<BetaToolResultBlockParam['content'], string | undefined>;
  readonly summary: string;
  constructor(blocks: ToolContent['blocks'], summary: string) {
    this.blocks = blocks;
    this.summary = summary;
  }
}

interface ExecuteOptions {
  tools: AnyTool[];
  runId: number;
  dryRun: boolean;
  signal: AbortSignal;
  toolContext: ToolContext;
}

/** Le début du nom des outils qui confient une tâche à un autre agent (agent_<id>, src/tools/agents.ts). */
const DELEGATION_PREFIX = 'agent_';

/**
 * Exécute chaque bloc tool_use de la réponse et renvoie tous les tool_result, dans l'ordre des blocs
 * (à renvoyer à Claude dans un seul message « user »). Une erreur d'outil ne casse pas l'exécution :
 * elle est renvoyée à Claude avec is_error, pour qu'il puisse corriger ou abandonner.
 */
export async function executeToolCalls(content: BetaContentBlock[], options: ExecuteOptions): Promise<BetaToolResultBlockParam[]> {
  // Seuls les outils à nous : les outils serveur (server_tool_use) ont déjà été exécutés par l'API.
  const calls = content.filter((block): block is Extract<BetaContentBlock, { type: 'tool_use' }> => block.type === 'tool_use');

  const execute = async (block: (typeof calls)[number]): Promise<BetaToolResultBlockParam> => {
    options.signal.throwIfAborted();
    recordEvent(options.runId, 'appel_outil', block.name, { id: block.id, input: block.input });
    const { text, blocks, isError } = await runOne(block.name, block.input, options);
    recordEvent(options.runId, 'resultat_outil', `${block.name}${isError ? ' (erreur)' : ''}`, {
      id: block.id,
      result: text,
      isError,
    });
    return { type: 'tool_result', tool_use_id: block.id, content: blocks ?? text, ...(isError ? { is_error: true } : {}) };
  };

  // Les tâches confiées à des agents différents partent en même temps (Claude ne les demande ensemble que si elles
  // sont indépendantes). Le reste passe dans l'ordre, comme deux tâches au même agent : il lit puis écrit ses notes.
  let inOrder: Promise<unknown> = Promise.resolve();
  const perAgent = new Map<string, Promise<unknown>>();
  const pending = calls.map((block) => {
    const delegation = block.name.startsWith(DELEGATION_PREFIX);
    const after = delegation ? (perAgent.get(block.name) ?? Promise.resolve()) : inOrder;
    const result = after.then(
      () => execute(block),
      () => execute(block),
    );
    const done = result.then(
      () => undefined,
      () => undefined,
    );
    if (delegation) perAgent.set(block.name, done);
    else inOrder = done;
    return result;
  });
  // Tout est attendu avant de rendre la main, même si l'un s'arrête (exécution arrêtée) : rien ne tourne encore derrière.
  const outcomes = await Promise.allSettled(pending);
  const failed = outcomes.find((outcome) => outcome.status === 'rejected');
  if (failed) throw failed.reason;
  // Arrêtée pendant ses outils (une réponse attendue, une tâche confiée) : elle s'arrête là, sans requête de plus.
  options.signal.throwIfAborted();
  return outcomes.map((outcome) => (outcome as PromiseFulfilledResult<BetaToolResultBlockParam>).value);
}

async function runOne(
  name: string,
  rawInput: unknown,
  options: ExecuteOptions,
): Promise<{ text: string; blocks?: ToolContent['blocks']; isError: boolean }> {
  const tool = options.tools.find((t) => t.name === name);
  if (!tool) return { text: `Outil inconnu : ${name}`, isError: true };

  const parsed = tool.input.safeParse(rawInput);
  if (!parsed.success) return { text: `Paramètres invalides : ${z.prettifyError(parsed.error)}`, isError: true };

  if (options.dryRun && tool.access !== 'lecture') {
    return { text: `[simulation] ${name} n'a pas été exécuté (mode simulation : aucune écriture).`, isError: false };
  }

  if (tool.access === 'validation') {
    let summary: string | null = null;
    try {
      summary = tool.preview?.(parsed.data, options.toolContext) ?? null;
    } catch (error) {
      // Un aperçu qui échoue (ex. note introuvable) est renvoyé à Claude comme une erreur d'outil.
      return { text: error instanceof Error ? error.message : String(error), isError: true };
    }
    const approval = createApproval({ runId: options.runId, agentId: options.toolContext.agentId, tool: name, input: parsed.data, summary });
    recordEvent(options.runId, 'validation', `Demande n°${approval.id} : ${summary ?? name}`, { approvalId: approval.id, input: parsed.data });
    return {
      text: `Demande n°${approval.id} enregistrée : l'action sera exécutée seulement si l'utilisateur l'accepte. Ne la redemande pas.`,
      isError: false,
    };
  }

  try {
    const result = await tool.run(parsed.data, options.toolContext);
    return { text: stringify(result), ...(result instanceof ToolContent ? { blocks: result.blocks } : {}), isError: false };
  } catch (error) {
    return { text: error instanceof Error ? error.message : String(error), isError: true };
  }
}

export function stringify(value: unknown): string {
  if (value instanceof ToolContent) return value.summary;
  if (value === undefined || value === null) return 'OK';
  return typeof value === 'string' ? value : JSON.stringify(value, null, 2);
}
