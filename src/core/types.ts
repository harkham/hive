// Les contrats entre la plateforme, les harnais et les agents. Un harnais = harnais/<id>/harnais.ts dans le dépôt, qui
// exporte defineHarness({...}) : sa méthode run(ctx) est la boucle qui parle à Claude. Un agent = un dossier de
// données data/agents/<id>/ (agent.json, instructions.md) qui choisit son harnais.
import type Anthropic from '@anthropic-ai/sdk';
import type { z } from 'zod';

export type BetaMessage = Anthropic.Beta.Messages.BetaMessage;
export type BetaMessageParam = Anthropic.Beta.Messages.BetaMessageParam;
export type BetaContentBlock = Anthropic.Beta.Messages.BetaContentBlock;
export type BetaTool = Anthropic.Beta.Messages.BetaTool;
export type BetaToolResultBlockParam = Anthropic.Beta.Messages.BetaToolResultBlockParam;
export type BetaTextBlockParam = Anthropic.Beta.Messages.BetaTextBlockParam;
export type BetaContentBlockParam = Anthropic.Beta.Messages.BetaContentBlockParam;
/** Une définition d'outil pour l'API : outil à nous (BetaTool) ou outil exécuté par l'API elle-même (web_search…). */
export type BetaToolUnion = Anthropic.Beta.Messages.BetaToolUnion;
export type ClaudeParams = Anthropic.Beta.Messages.MessageCreateParamsNonStreaming;

export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export type Trigger = 'manuel' | 'planifie' | 'nouveaute' | 'scenario' | 'webhook' | 'cli' | 'test' | 'chat' | 'agent';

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
  /** Simulation : rien n'est modifié (se transmet aux agents à qui on confie une tâche). */
  dryRun: boolean;
  notes: NotesApi;
  state: StateApi;
  log(message: string, data?: unknown): void;
  /**
   * Confie une tâche à un autre agent : une exécution normale de cet agent, rattachée à celle-ci, dont on attend la fin.
   * Absent quand l'outil tourne après une validation (plus d'exécution en cours à laquelle rattacher la tâche).
   */
  delegate?(agentId: string, task: string): Promise<{ id: number; status: string; result: string | null; error: string | null }>;
  /**
   * Pose une question à l'utilisateur et attend sa réponse (null : pas de réponse à temps). Absent dans le chat et pour
   * une tâche confiée : là, l'agent pose sa question dans sa réponse, sans bloquer la conversation.
   */
  askUser?(question: string, choices: string[]): Promise<string | null>;
  /** L'appel vient d'être accepté par toi dans « À valider » (l'outil n'a plus à demander ton accord). */
  approved?: boolean;
  /** Annulé quand tu arrêtes l'exécution (absent après une validation). */
  signal?: AbortSignal;
  /**
   * Ce que l'envoi de mails accepte pour cette exécution (formulaire de Courrier) : le compte, les destinataires (À et
   * Copie, exactement), l'objet donné et, en « texte exact », le texte. L'outil refuse ce qui en diffère, même si
   * l'agent le demande.
   */
  mailLock?: MailLock;
}

export interface MailLock {
  account?: string;
  /** Les destinataires : tous, et eux seuls (ni copie cachée, ni adresse de réponse). */
  to?: string[];
  cc?: string[];
  subject?: string;
  text?: string;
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
  /**
   * L'outil a besoin de l'exécution en cours (ex. ctx.delegate) : il ne peut pas attendre ta validation, et l'interface
   * ne propose pas « Avec ton accord » pour lui.
   */
  needsRun?: boolean;
  /**
   * L'outil agit hors de Hive (envoie un mail…) : jamais en « lecture », qui l'exécuterait aussi en simulation. Il
   * reste « avec ton accord » ou « écriture ».
   */
  acts?: boolean;
  run(input: z.infer<S>, ctx: ToolContext): unknown | Promise<unknown>;
  /** Facultatif : une phrase qui décrit l'appel, affichée dans « À valider » (ex. « Supprimer la note n°3 "Courses" »). */
  preview?(input: z.infer<S>, ctx: ToolContext): string;
  /**
   * Outil exécuté par l'API Claude elle-même (recherche web…) : sa définition pour un modèle donné.
   * Hive se contente de le déclarer ; run() n'est jamais appelé (voir defineServerTool).
   */
  server?(model: string): BetaToolUnion;
}
export type AnyTool = ToolDef<any>;

export interface AgentSettings {
  enabled: boolean;
  schedule: string | null;
  model: string;
  effort: Effort;
  task: string;
  /** Seulement s'il y a du nouveau : l'outil que Hive appelle à chaque échéance (null : lancé à chaque échéance). */
  watch: WatchConfig | null;
  /** Plafond de dépenses en dollars par mois (null : sans plafond). */
  monthlyBudget: number | null;
}

/** Un outil en lecture de l'agent et ses paramètres : Hive l'appelle lui-même, et lance l'agent si le résultat change. */
export interface WatchConfig {
  tool: string;
  input: Record<string, unknown>;
}

/** Un harnais : sa boucle (run) et ses outils de base. Son nom et sa description sont montrés quand on le choisit. */
export interface HarnessDef {
  name: string;
  description: string;
  /**
   * Les outils déclarés dans le code. Une fonction est relue à chaque exécution : utile pour une liste qui change,
   * comme les autres agents (agentTools).
   */
  tools: AnyTool[] | (() => AnyTool[]);
  /** Valeurs de départ ; l'interface (Réglages) peut les remplacer. */
  defaults: { model: string; effort: Effort; task: string; schedule?: string | null };
  /** La boucle. Ce qu'elle renvoie devient le résultat de l'exécution. */
  run(ctx: AgentContext): Promise<string | void>;
}

/**
 * Un agent prêt à tourner : son harnais, avec le nom, la description (ce que lit Hive pour lui confier une tâche) et la
 * tâche par défaut de l'agent (agent.json).
 */
export type AgentDef = HarnessDef;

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
  /** Les outils de l'agent au format attendu par l'API (pour le modèle des réglages, ou celui donné). */
  toolDefinitions(model?: string): BetaToolUnion[];
  /** La conversation du chat dont vient la tâche, ou null hors du chat. */
  conversation: ConversationApi | null;
  /** Les fichiers joints à ton message dans le chat, déjà envoyés à l'API Files (vide sinon). */
  attachments: Attachment[];
  /** Exécute les blocs tool_use d'une réponse et renvoie les tool_result à renvoyer à Claude. */
  runTools(content: BetaContentBlock[]): Promise<BetaToolResultBlockParam[]>;
}

/** Un fichier joint à un message du chat. Il est chez Anthropic : un message le cite par son file_id. */
export interface Attachment {
  fileId: string;
  name: string;
  /** Le type envoyé à l'API (text/plain pour un .csv ou un .md). */
  mediaType: string;
  /** Le bloc qui le porte dans un message : image, ou document (PDF, texte). */
  kind: 'image' | 'document';
  /** Taille en octets. */
  size: number;
}

/** Le rapport dont parle une conversation ouverte avec « Discuter » : une exécution terminée et son résultat. */
export interface ConversationAbout {
  runId: number;
  agentId: string;
  agentName: string;
  task: string;
  /** Le résultat de l'exécution. */
  report: string;
  startedAt: string;
}

/** Une conversation du chat, vue par le harnais. */
export interface ConversationApi {
  id: number;
  /** Ouverte depuis un rapport : à joindre au message tant que l'historique est vide (le premier message a pu échouer). */
  about: ConversationAbout | null;
  /** Les messages échangés jusqu'ici, au format de l'API (réflexions et résultats d'outils compris). */
  history: BetaMessageParam[];
  /** Remplace l'historique : à appeler à la fin d'une réponse réussie, avec tous les messages. */
  save(messages: BetaMessageParam[]): void;
}
