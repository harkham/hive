// Les harnais et les agents.
// - Un harnais, c'est du code dans le dépôt : harnais/<id>/harnais.ts (la boucle qui parle à Claude, ses outils).
// - Un agent, ce sont des données : data/agents/<id>/ avec agent.json (nom, description, harnais choisi) et
//   instructions.md (son rôle). Il se crée, se modifie et se supprime depuis l'interface, sans redémarrage.
// Au premier démarrage (data/agents absent), les agents livrés (agents/ du dépôt : Hive, Carnet) y sont copiés.
// Un harnais ou un agent qui ne se charge pas n'empêche pas les autres de tourner : l'erreur est affichée dans
// l'interface.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { config } from '../config.ts';
import { db } from './db.ts';
import type { AgentDef, AnyTool, HarnessDef } from './types.ts';

export interface LoadedHarness {
  id: string;
  file: string;
  def?: HarnessDef;
  error?: string;
}

export interface LoadedAgent {
  id: string;
  dir: string;
  /** Le harnais choisi dans agent.json (null si agent.json est illisible). */
  harness: string | null;
  def?: AgentDef;
  error?: string;
}
export type ReadyAgent = LoadedAgent & { def: AgentDef };

const ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/;
/** L'outil qui confie une tâche à un agent s'appelle agent_<id>, et l'API limite un nom d'outil à 64 caractères. */
const MAX_ID_LENGTH = 40;

const AgentFile = z.object({
  name: z.string().trim().min(1),
  description: z.string().trim().min(1),
  harness: z.string().min(1),
  /** Tâche par défaut (sinon celle du harnais) ; l'onglet Réglages peut la remplacer. */
  task: z.string().optional(),
  /** Agents livrés : les outils activés à leur arrivée (ensuite, l'onglet Outils fait foi). */
  tools: z.array(z.object({ key: z.string(), access: z.enum(['lecture', 'ecriture', 'validation']) })).optional(),
});
type AgentFile = z.infer<typeof AgentFile>;

const badRequest = (message: string) => Object.assign(new Error(message), { statusCode: 400 });

let harnesses = new Map<string, LoadedHarness>();
let agents = new Map<string, LoadedAgent>();

/** (Re)charge les harnais et les agents : au démarrage, et après chaque création, modification ou suppression. */
export async function loadAgents(): Promise<void> {
  harnesses = await loadHarnesses();
  seedAgents();
  const next = new Map<string, LoadedAgent>();
  for (const entry of fs.readdirSync(config.agentsDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const agent: LoadedAgent = { id: entry.name, dir: path.join(config.agentsDir, entry.name), harness: null };
    try {
      if (!ID_PATTERN.test(entry.name)) throw new Error('Nom de dossier invalide : minuscules, chiffres et tirets uniquement.');
      const file = readAgentFile(agent.dir);
      agent.harness = file.harness;
      const harness = harnesses.get(file.harness);
      if (!harness) throw new Error(`Harnais inconnu : ${file.harness} (aucun harnais/${file.harness}/harnais.ts).`);
      if (!harness.def) throw new Error(`Le harnais ${file.harness} ne se charge pas : ${harness.error?.split('\n')[0]}`);
      agent.def = forAgent(agent.id, file, harness.def);
    } catch (error) {
      agent.error = error instanceof z.ZodError ? `agent.json invalide : ${z.prettifyError(error)}` : explain(error);
      console.error(`[agents] ${entry.name} n'a pas pu être chargé :\n${agent.error}`);
    }
    next.set(agent.id, agent);
  }
  agents = next;
}

async function loadHarnesses(): Promise<Map<string, LoadedHarness>> {
  const next = new Map<string, LoadedHarness>();
  for (const entry of fs.readdirSync(config.harnessDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const file = path.join(config.harnessDir, entry.name, 'harnais.ts');
    if (!fs.existsSync(file)) continue;
    const harness: LoadedHarness = { id: entry.name, file };
    try {
      const mod = (await import(pathToFileURL(file).href)) as { default?: HarnessDef };
      const def = mod.default;
      if (!def || typeof def.run !== 'function') throw new Error('harnais.ts doit faire « export default defineHarness({ ... }) ».');
      // Une liste fixe est vérifiée dès le chargement ; une fonction (liste qui change) l'est à chaque exécution.
      if (Array.isArray(def.tools)) checkDuplicates(def.tools);
      harness.def = def;
    } catch (error) {
      harness.error = explain(error);
      console.error(`[harnais] ${entry.name} n'a pas pu être chargé :\n${harness.error}`);
    }
    next.set(harness.id, harness);
  }
  return next;
}

/** La liste des agents livrés déjà proposés (dans le dossier des agents) : un agent supprimé ne revient pas. */
const OFFERED_FILE = '.agents-livres.json';

/**
 * Les agents livrés avec Hive (agents/ du dépôt) : copiés au premier démarrage, et ajoutés ensuite quand une nouvelle
 * version en apporte un (Courrier…). Une seule fois chacun : un agent livré que tu as supprimé ne revient pas. Les
 * outils qu'il déclare (agent.json, « tools ») sont activés à son arrivée.
 */
function seedAgents(): void {
  const seeds = fs.existsSync(config.seedAgentsDir)
    ? fs.readdirSync(config.seedAgentsDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)
    : [];
  const listFile = path.join(config.agentsDir, OFFERED_FILE);
  const fresh = !fs.existsSync(config.agentsDir);
  // Une installation d'avant cette liste avait déjà reçu Hive et Carnet (supprimés depuis, ils ne reviennent pas).
  const offered: string[] = fresh ? [] : fs.existsSync(listFile) ? (JSON.parse(fs.readFileSync(listFile, 'utf8')) as string[]) : ['hive', 'carnet'];
  fs.mkdirSync(config.agentsDir, { recursive: true });
  for (const id of seeds) {
    if (offered.includes(id)) continue;
    offered.push(id);
    const target = path.join(config.agentsDir, id);
    if (fs.existsSync(target)) continue;
    fs.cpSync(path.join(config.seedAgentsDir, id), target, { recursive: true });
    const insert = db().prepare('INSERT OR IGNORE INTO agent_tools (agent_id, tool_key, access) VALUES (?, ?, ?)');
    for (const tool of readAgentFile(target).tools ?? []) insert.run(id, tool.key, tool.access);
  }
  fs.writeFileSync(listFile, `${JSON.stringify(offered)}\n`);
}

function readAgentFile(dir: string): AgentFile {
  return AgentFile.parse(JSON.parse(fs.readFileSync(path.join(dir, 'agent.json'), 'utf8')));
}

/** Le nom de l'outil qui confie une tâche à un agent (src/tools/agents.ts). */
export const delegationToolName = (agentId: string): string => `agent_${agentId.replaceAll('-', '_')}`;

/** Le harnais, avec l'identité de l'agent. Un agent ne se confie pas de tâche à lui-même : son propre outil agent_<id> est retiré. */
function forAgent(id: string, file: AgentFile, harness: HarnessDef): AgentDef {
  const self = delegationToolName(id);
  const withoutSelf = (tools: AnyTool[]) => tools.filter((tool) => tool.name !== self);
  const tools = harness.tools;
  return {
    ...harness,
    name: file.name,
    description: file.description,
    tools: typeof tools === 'function' ? () => withoutSelf(tools()) : withoutSelf(tools),
    defaults: { ...harness.defaults, ...(file.task ? { task: file.task } : {}) },
  };
}

function checkDuplicates(tools: AnyTool[]): AnyTool[] {
  const names = new Set<string>();
  for (const tool of tools) {
    if (names.has(tool.name)) throw new Error(`Outil en double : ${tool.name}`);
    names.add(tool.name);
  }
  return tools;
}

const explain = (error: unknown) => (error instanceof Error ? (error.stack ?? error.message) : String(error));

/** Les outils déclarés dans le harnais d'un agent (une liste, ou une fonction relue à chaque appel). */
export function declaredTools(def: AgentDef): AnyTool[] {
  return checkDuplicates(typeof def.tools === 'function' ? def.tools() : def.tools);
}

export function listAgents(): LoadedAgent[] {
  return [...agents.values()].sort((a, b) => a.id.localeCompare(b.id));
}

export function getAgent(id: string): LoadedAgent | undefined {
  return agents.get(id);
}

export function getReadyAgent(id: string): ReadyAgent {
  const agent = agents.get(id);
  if (!agent) throw new Error(`Agent inconnu : ${id}`);
  if (!agent.def) throw new Error(`L'agent ${id} n'a pas pu être chargé : ${agent.error?.split('\n')[0]}`);
  return agent as ReadyAgent;
}

/** Les harnais qu'un nouvel agent peut choisir. */
export function listHarnesses(): Array<{ id: string; name: string; description: string; error?: string }> {
  return [...harnesses.values()]
    .sort((a, b) => (a.id === 'modele' ? -1 : b.id === 'modele' ? 1 : a.id.localeCompare(b.id)))
    .map((h) => (h.def ? { id: h.id, name: h.def.name, description: h.def.description } : { id: h.id, name: h.id, description: '', error: h.error }));
}

export function harnessName(id: string | null): string | null {
  return (id && harnesses.get(id)?.def?.name) ?? id;
}

/** Le rôle proposé à un nouvel agent : NOM_AGENT et DESCRIPTION_AGENT y sont à remplacer. */
export function roleTemplate(): string {
  return fs.readFileSync(path.join(config.harnessDir, 'modele', 'instructions.md'), 'utf8');
}

// ---- Les fichiers montrés dans l'onglet Harnais : le rôle de l'agent (une donnée) et le code de son harnais.
const ROLE = 'instructions.md';
const HARNESS_FILE = 'harnais.ts';

export function agentFiles(agent: LoadedAgent): string[] {
  return agent.harness && harnesses.has(agent.harness) ? [ROLE, HARNESS_FILE] : [ROLE];
}

/** Chemin d'un fichier montré pour l'agent, en refusant tout autre nom. */
export function agentFilePath(agent: LoadedAgent, name: string): string {
  if (name === ROLE) return path.join(agent.dir, ROLE);
  const harness = name === HARNESS_FILE && agent.harness ? harnesses.get(agent.harness) : undefined;
  if (!harness) throw Object.assign(new Error(`Fichier introuvable : ${name}`), { statusCode: 404 });
  return harness.file;
}

/** Le code d'un harnais ne se modifie qu'en local (sourceEditing) ; le rôle d'un agent, partout : c'est une donnée. */
export const isCode = (name: string): boolean => name === HARNESS_FILE;

// ---- Créer, modifier, supprimer un agent (depuis l'interface)
export async function createAgent(input: { id: string; name: string; description: string; harness: string; instructions: string }): Promise<LoadedAgent> {
  const { id } = input;
  if (!ID_PATTERN.test(id) || id.length > MAX_ID_LENGTH) {
    throw badRequest(`Identifiant invalide : minuscules, chiffres et tirets, ${MAX_ID_LENGTH} caractères au plus (ex. « depenses », « tri-mails »).`);
  }
  const dir = path.join(config.agentsDir, id);
  if (agents.has(id) || fs.existsSync(dir)) throw badRequest(`Un agent « ${id} » existe déjà.`);
  if (!harnesses.get(input.harness)?.def) throw badRequest(`Harnais inconnu ou en erreur : ${input.harness}`);
  const file = AgentFile.parse({ name: input.name, description: input.description, harness: input.harness });
  fs.mkdirSync(dir, { recursive: true });
  writeAgentFile(dir, file);
  fs.writeFileSync(path.join(dir, ROLE), input.instructions);
  await loadAgents();
  return agents.get(id)!;
}

/** Nom et description (le harnais, lui, se choisit à la création). */
export async function updateAgent(id: string, patch: { name?: string; description?: string }): Promise<LoadedAgent> {
  const agent = agents.get(id);
  if (!agent) throw Object.assign(new Error(`Agent inconnu : ${id}`), { statusCode: 404 });
  const file = AgentFile.parse({ ...readAgentFile(agent.dir), ...patch });
  writeAgentFile(agent.dir, file);
  await loadAgents();
  return agents.get(id)!;
}

/**
 * Supprime le dossier de l'agent et ce qui n'appartient qu'à lui (réglages, outils activés, état, notes qui lui étaient
 * destinées) : un agent recréé plus tard sous le même id repart de zéro. Ses exécutions restent dans l'Historique.
 */
export async function deleteAgent(id: string): Promise<void> {
  const agent = agents.get(id);
  if (!agent) throw Object.assign(new Error(`Agent inconnu : ${id}`), { statusCode: 404 });
  fs.rmSync(agent.dir, { recursive: true, force: true });
  const d = db();
  d.exec('BEGIN');
  try {
    for (const table of ['agent_settings', 'agent_tools', 'agent_state', 'note_agents', 'agent_hooks']) {
      d.prepare(`DELETE FROM ${table} WHERE agent_id = ?`).run(id);
    }
    d.exec('COMMIT');
  } catch (error) {
    d.exec('ROLLBACK');
    throw error;
  }
  await loadAgents();
}

function writeAgentFile(dir: string, file: AgentFile): void {
  fs.writeFileSync(path.join(dir, 'agent.json'), `${JSON.stringify(file, null, 2)}\n`);
}
