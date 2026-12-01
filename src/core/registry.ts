// Découverte des agents : chaque dossier agents/<id>/ contenant un agent.ts (les dossiers commençant par _ sont ignorés).
// Un agent qui ne se charge pas (erreur de syntaxe, export manquant) n'empêche pas les autres de tourner :
// l'erreur est affichée dans l'interface.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { config } from '../config.ts';
import type { AgentDef, AnyTool } from './types.ts';

export interface LoadedAgent {
  id: string;
  dir: string;
  def?: AgentDef;
  error?: string;
}
export type ReadyAgent = LoadedAgent & { def: AgentDef };

const ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/;
let agents = new Map<string, LoadedAgent>();

export async function loadAgents(): Promise<void> {
  const next = new Map<string, LoadedAgent>();
  const entries = fs.readdirSync(config.agentsDir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('_') || entry.name.startsWith('.')) continue;
    const dir = path.join(config.agentsDir, entry.name);
    const file = path.join(dir, 'agent.ts');
    if (!fs.existsSync(file)) continue;
    const agent: LoadedAgent = { id: entry.name, dir };
    try {
      if (!ID_PATTERN.test(entry.name)) throw new Error('Nom de dossier invalide : minuscules, chiffres et tirets uniquement.');
      const mod = (await import(pathToFileURL(file).href)) as { default?: AgentDef };
      const def = mod.default;
      if (!def || typeof def.run !== 'function') throw new Error('agent.ts doit faire « export default defineAgent({ ... }) ».');
      // Une liste fixe est vérifiée dès le chargement ; une fonction (liste qui change) l'est à chaque exécution.
      if (Array.isArray(def.tools)) checkDuplicates(def.tools);
      agent.def = def;
    } catch (error) {
      agent.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
      console.error(`[agents] ${entry.name} n'a pas pu être chargé :\n${agent.error}`);
    }
    next.set(agent.id, agent);
  }
  agents = next;
}

function checkDuplicates(tools: AnyTool[]): AnyTool[] {
  const names = new Set<string>();
  for (const tool of tools) {
    if (names.has(tool.name)) throw new Error(`Outil en double : ${tool.name}`);
    names.add(tool.name);
  }
  return tools;
}

/** Les outils déclarés dans le agent.ts d'un agent (une liste, ou une fonction relue à chaque appel). */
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

/** Fichiers du dossier de l'agent qu'on peut afficher (et modifier en local) dans l'interface. */
export function agentFiles(agent: LoadedAgent): string[] {
  return fs
    .readdirSync(agent.dir)
    .filter((name) => /\.(ts|md|json)$/.test(name))
    .sort((a, b) => (a === 'agent.ts' ? -1 : b === 'agent.ts' ? 1 : a.localeCompare(b)));
}

/** Chemin d'un fichier de l'agent, en refusant tout ce qui sortirait de son dossier. */
export function agentFilePath(agent: LoadedAgent, name: string): string {
  if (!agentFiles(agent).includes(name)) throw new Error(`Fichier introuvable : ${name}`);
  return path.join(agent.dir, name);
}
