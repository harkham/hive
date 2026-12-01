// Les contrats entre la plateforme et les agents. Un agent = un dossier agents/<id>/ avec un agent.ts qui
// exporte defineAgent({...}). Sa méthode run(ctx) est le harnais : la boucle qui parle à Claude.
import type Anthropic from '@anthropic-ai/sdk';
import type { z } from 'zod';

export type BetaMessage = Anthropic.Beta.Messages.BetaMessage;
export type BetaMessageParam = Anthropic.Beta.Messages.BetaMessageParam;
export type BetaContentBlock = Anthropic.Beta.Messages.BetaContentBlock;
export type BetaTool = Anthropic.Beta.Messages.BetaTool;
export type BetaToolResultBlockParam = Anthropic.Beta.Messages.BetaToolResultBlockParam;
export type BetaTextBlockParam = Anthropic.Beta.Messages.BetaTextBlockParam;
export type ClaudeParams = Anthropic.Beta.Messages.MessageCreateParamsNonStreaming;

export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export type Trigger = 'manuel' | 'planifie' | 'cli' | 'test';

/**
 * Niveau d'accès d'un outil, appliqué par ctx.runTools :
 * - lecture    : exécuté directement, même en simulation ;
 * - ecriture   : exécuté directement, sauf en simulation ;
 * - validation : pas exécuté, une demande arrive dans « À valider » et l'outil tourne quand tu l'acceptes.
 */
export type ToolAccess = 'lecture' | 'ecriture' | 'validation';

/** Ce qu'un outil reçoit pour travailler (aussi quand il est exécuté plus tard, après ta validation). */
export interface ToolContext {
  agentId: string;
  runId: number | null;
  notes: NotesApi;
  state: StateApi;
  log(message: string, data?: unknown): void;
}

export interface ToolDef<S extends z.ZodObject = z.ZodObject> {
  /** Lettres, chiffres, _ et - uniquement (contrainte de l'API). */
  name: string;
  /** Ce que Claude lit pour décider d'utiliser l'outil : quand l'utiliser, ce qu'il renvoie. */
  description: string;
  input: S;
  /** Schéma JSON envoyé à Claude, s'il ne vient pas de Zod (outils des serveurs MCP). */
  jsonSchema?: Record<string, unknown>;
  access: ToolAccess;
  run(input: z.infer<S>, ctx: ToolContext): unknown | Promise<unknown>;
  /** Facultatif : une phrase qui décrit l'appel, affichée dans « À valider » (ex. « Supprimer la note n°3 "Courses" »). */
  preview?(input: z.infer<S>, ctx: ToolContext): string;
}
export type AnyTool = ToolDef<any>;

export interface AgentSettings {
  enabled: boolean;
  schedule: string | null;
  model: string;
  effort: Effort;
  task: string;
}

export interface AgentDef {
  name: string;
  description: string;
  tools: AnyTool[];
  /** Valeurs de départ ; l'interface (Réglages) peut les remplacer. */
  defaults: { model: string; effort: Effort; task: string; schedule?: string | null };
  /** Le harnais. Ce qu'il renvoie devient le résultat de l'exécution. */
  run(ctx: AgentContext): Promise<string | void>;
}

export interface Note {
  id: number;
  /** 'global' : lue par tous les agents. 'agents' : seulement par ceux de `agents`. */
  scope: 'global' | 'agents';
  /** Les agents qui la lisent quand scope vaut 'agents' (vide sinon). */
  agents: string[];
  title: string;
  content: string;
  author: string;
  /** Épinglée : l'agent la reçoit en entier dans son prompt. Sinon, seulement son titre. */
  pinned: boolean;
  created_at: string;
  updated_at: string;
}

export interface NotesApi {
  /** Notes visibles par l'agent : globales + les siennes. */
  list(): Note[];
  search(query: string): Note[];
  get(id: number): Note | undefined;
  create(input: { title: string; content: string; scope?: 'global' | 'agent' }): Note;
  update(id: number, patch: { title?: string; content?: string }): Note;
  remove(id: number): void;
  /** Qui lit la note, vu par cet agent : « tous les agents », « toi seul », « toi et depenses ». */
  where(note: Note): string;
  /** Le carnet mis en forme pour un prompt système. */
  forPrompt(): string;
}

export interface StateApi {
  get<T = unknown>(key: string): T | undefined;
  set(key: string, value: unknown): void;
}

export interface AgentContext extends ToolContext {
  agent: { id: string; name: string; dir: string };
  run: { id: number; trigger: Trigger; dryRun: boolean };
  /** Ce qu'on demande à l'agent pour cette exécution. */
  task: string;
  settings: AgentSettings;
  /** Annulé quand tu cliques sur « Arrêter ». */
  signal: AbortSignal;
  /** Contenu de instructions.md, relu à chaque exécution. */
  instructions(): string;
  /** Appel à Claude (client.beta.messages.create), avec la requête et la réponse enregistrées dans le journal. */
  claude(params: ClaudeParams): Promise<BetaMessage>;
  /** Les outils de l'agent au format attendu par l'API. */
  toolDefinitions(): BetaTool[];
  /** Exécute les blocs tool_use d'une réponse et renvoie les tool_result à renvoyer à Claude. */
  runTools(content: BetaContentBlock[]): Promise<BetaToolResultBlockParam[]>;
}
