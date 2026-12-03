// Les projets de la section Développement : un projet, c'est un agent au harnais « Claude Code » et le clone de son
// dépôt dans data/espaces/<agent>/. Connecter un dépôt GitHub clone le dépôt et crée l'agent ; il se lance, se
// planifie et s'utilise dans les scénarios comme n'importe quel agent.
//
// Le dépôt GitHub d'un projet est retenu ici, à sa connexion : Hive pousse vers cette adresse, jamais vers celle écrite
// dans le .git/config du clone (que Claude Code a pu modifier).
import fs from 'node:fs';
import { db, now, parseJson } from './db.ts';
import { authGithub, espaceDe, espacesDir, git, infoEspace, type EspaceInfo } from './espaces.ts';
import { getGithubRepo, githubToken } from './github.ts';
import type { ModePublication } from './publication.ts';
import { createAgent, getReadyAgent, listAgents } from './registry.ts';
import { getServeur } from './serveurs.ts';
import { getSettings } from './settings.ts';

export interface ProjetDepot {
  /** « proprietaire/nom » sur GitHub. */
  repo: string;
  defaultBranch: string;
  connectedAt: string;
  /** Après le travail : pull request (par défaut), fusion automatique, ou directement sur la branche principale. */
  publication?: ModePublication;
}

function readAll(): Record<string, ProjetDepot> {
  const row = db().prepare("SELECT value FROM dev_settings WHERE key = 'projets'").get() as { value: string } | undefined;
  return parseJson<Record<string, ProjetDepot>>(row?.value) ?? {};
}

function writeAll(projets: Record<string, ProjetDepot>): void {
  db()
    .prepare("INSERT INTO dev_settings (key, value, updated_at) VALUES ('projets', ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at")
    .run(JSON.stringify(projets), now());
}

/** Le dépôt GitHub d'un projet, tel que retenu à sa connexion (null : projet local, sans GitHub). */
export function depotDe(agentId: string): ProjetDepot | null {
  return readAll()[agentId] ?? null;
}

export const CLAUDE_CODE = 'claude-code';

const ROLE = (repo: string) => `Tu es le développeur du dépôt ${repo}. Ses instructions sont dans son CLAUDE.md : lis-les d'abord.

- Une tâche à la fois, petite et vérifiée : lance les tests (ou le build) avant de commiter.
- Si quelque chose est ambigu ou risqué, fais la version la plus prudente et dis-le dans ta réponse.
- Ne touche ni aux secrets, ni à la configuration de déploiement, sauf si la tâche le demande.
`;

/** Un id d'agent libre, tiré du nom du dépôt (ni agent ni espace de travail de ce nom). */
function freeId(repo: string): string {
  const base =
    (repo.split('/')[1] ?? repo)
      .toLowerCase()
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 28) || 'projet';
  const taken = new Set(listAgents().map((a) => a.id));
  for (let n = 1; ; n++) {
    const id = n === 1 ? base : `${base}-${n}`;
    // lstat : un lien symbolique cassé compte aussi comme pris.
    const libre = (() => {
      try {
        fs.lstatSync(espaceDe(id));
        return false;
      } catch {
        return true;
      }
    })();
    if (!taken.has(id) && libre) return id;
  }
}

/** Clone le dépôt et crée son agent. */
export async function connecterDepot(input: { repo: string; name?: string }): Promise<string> {
  const token = githubToken();
  if (!token) throw Object.assign(new Error('Ajoute d’abord ton jeton GitHub.'), { statusCode: 400 });
  const repo = await getGithubRepo(input.repo);
  const id = freeId(repo.fullName);
  fs.mkdirSync(espacesDir(), { recursive: true });
  try {
    await git(espacesDir(), ['clone', '--quiet', `https://github.com/${repo.fullName}.git`, id], authGithub(token));
    await createAgent({
      id,
      name: input.name?.trim() || repo.fullName.split('/')[1]!,
      description: `Développe ${repo.fullName} avec Claude Code : les tickets de son tableau, une branche et une pull request par ticket.`,
      harness: CLAUDE_CODE,
      instructions: ROLE(repo.fullName),
    });
  } catch (error) {
    fs.rmSync(espaceDe(id), { recursive: true, force: true });
    throw error;
  }
  writeAll({ ...readAll(), [id]: { repo: repo.fullName, defaultBranch: repo.defaultBranch, connectedAt: now() } });
  return id;
}

/** Change le mode de publication du projet (il doit être relié à GitHub). */
export function choisirPublication(agentId: string, mode: ModePublication): ProjetDepot {
  const all = readAll();
  const depot = all[agentId];
  if (!depot) throw Object.assign(new Error('Ce projet n’est pas relié à GitHub.'), { statusCode: 400 });
  all[agentId] = { ...depot, publication: mode };
  writeAll(all);
  return all[agentId]!;
}

/** Retire le projet de la section : l'espace de travail est effacé (les branches non poussées avec). L'agent reste. */
export function oublierEspace(agentId: string): void {
  fs.rmSync(espaceDe(agentId), { recursive: true, force: true });
  const all = readAll();
  delete all[agentId];
  writeAll(all);
}

export interface Projet {
  agentId: string;
  name: string;
  depot: ProjetDepot | null;
  espace: EspaceInfo;
  settings: { enabled: boolean; schedule: string | null; model: string };
}

/** Les agents au harnais Claude Code, avec leur dépôt et leur espace de travail. */
export async function listProjets(): Promise<Projet[]> {
  const depots = readAll();
  const agents = listAgents().filter((a) => a.harness === CLAUDE_CODE && a.def);
  return Promise.all(
    agents.map(async (agent) => {
      const settings = getSettings(getReadyAgent(agent.id));
      return {
        agentId: agent.id,
        name: agent.def!.name,
        depot: depots[agent.id] ?? null,
        espace: await infoEspace(agent.id),
        settings: { enabled: settings.enabled, schedule: settings.schedule, model: settings.model },
      };
    }),
  );
}

// ---- La vérification d'un projet : la commande que Hive lance lui-même après le travail de Claude Code

function verifications(): Record<string, string> {
  const row = db().prepare("SELECT value FROM dev_settings WHERE key = 'verifications'").get() as { value: string } | undefined;
  return parseJson<Record<string, string>>(row?.value) ?? {};
}

/** La commande de vérification du projet (« pnpm typecheck && pnpm test »), ou null. */
export function verificationDe(agentId: string): string | null {
  return verifications()[agentId] ?? null;
}

export function choisirVerification(agentId: string, commande: string | null): string | null {
  const all = verifications();
  if (commande?.trim()) all[agentId] = commande.trim();
  else delete all[agentId];
  db()
    .prepare("INSERT INTO dev_settings (key, value, updated_at) VALUES ('verifications', ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at")
    .run(JSON.stringify(all), now());
  return all[agentId] ?? null;
}

// ---- Le déploiement d'un projet : la commande que Hive lance sur un de tes serveurs quand le travail arrive dans la
// branche principale (src/core/deploiement.ts)

export interface ReglageDeploiement {
  /** L'id du serveur (il garde le réglage s'il est renommé). */
  serveur: number;
  commande: string;
}

function deploiements(): Record<string, ReglageDeploiement> {
  const row = db().prepare("SELECT value FROM dev_settings WHERE key = 'deploiements'").get() as { value: string } | undefined;
  return parseJson<Record<string, ReglageDeploiement>>(row?.value) ?? {};
}

/** Le déploiement réglé pour le projet, ou null. */
export function deploiementDe(agentId: string): ReglageDeploiement | null {
  return deploiements()[agentId] ?? null;
}

export function choisirDeploiement(agentId: string, reglage: ReglageDeploiement | null): ReglageDeploiement | null {
  if (reglage && !getServeur(reglage.serveur)) throw Object.assign(new Error(`Serveur inconnu : ${reglage.serveur}`), { statusCode: 400 });
  const all = deploiements();
  if (reglage?.commande.trim()) all[agentId] = { serveur: reglage.serveur, commande: reglage.commande.trim() };
  else delete all[agentId];
  db()
    .prepare("INSERT INTO dev_settings (key, value, updated_at) VALUES ('deploiements', ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at")
    .run(JSON.stringify(all), now());
  return all[agentId] ?? null;
}

// ---- L'advisor d'un projet : Claude Code consulte Fable (un modèle plus fort) quand il le juge utile

function advisors(): string[] {
  const row = db().prepare("SELECT value FROM dev_settings WHERE key = 'advisor'").get() as { value: string } | undefined;
  return parseJson<string[]>(row?.value) ?? [];
}

/** Claude Code a-t-il Fable comme advisor sur ce projet ? (décoché par défaut) */
export function advisorDe(agentId: string): boolean {
  return advisors().includes(agentId);
}

export function choisirAdvisor(agentId: string, actif: boolean): boolean {
  const autres = advisors().filter((id) => id !== agentId);
  db()
    .prepare("INSERT INTO dev_settings (key, value, updated_at) VALUES ('advisor', ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at")
    .run(JSON.stringify(actif ? [...autres, agentId] : autres), now());
  return actif;
}
