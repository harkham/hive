// Les espaces de travail de Claude Code : un dossier par agent (data/espaces/<agent>/), qui contient le clone de son
// dépôt. Chaque exécution part de la branche principale, travaille sur sa propre branche (hive/execution-<n>) et y
// commite ; rien n'est jamais fait sur la branche principale.
//
// Hive lance ici git lui-même (préparer, ranger, pousser). Le dépôt a pu être modifié par Claude Code : les hooks sont
// neutralisés, la configuration globale ignorée, et le jeton GitHub ne passe que par l'environnement de la commande,
// limité à github.com (jamais dans .git/config ni sur la ligne de commande).
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { config } from '../config.ts';

const run = promisify(execFile);

export const espacesDir = () => path.join(config.dataDir, 'espaces');
export const espaceDe = (agentId: string) => path.join(espacesDir(), agentId);
/** Le HOME de Claude Code : vide de toute configuration personnelle, gardé d'une exécution à l'autre. */
export const homeClaudeCode = () => path.join(espacesDir(), '.home');

export const IDENTITE_GIT = {
  GIT_AUTHOR_NAME: 'Hive (Claude Code)',
  GIT_AUTHOR_EMAIL: 'hive@localhost',
  GIT_COMMITTER_NAME: 'Hive (Claude Code)',
  GIT_COMMITTER_EMAIL: 'hive@localhost',
};

/** L'environnement des commandes git de Hive : construit de zéro, sans .env ni configuration personnelle. */
export function envGit(extra: Record<string, string> = {}): Record<string, string> {
  fs.mkdirSync(homeClaudeCode(), { recursive: true });
  return {
    PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
    HOME: homeClaudeCode(),
    LANG: process.env.LANG ?? 'C.UTF-8',
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    ...IDENTITE_GIT,
    ...extra,
  };
}

/** L'en-tête d'authentification GitHub, pour github.com seulement, passé par l'environnement de la commande. */
export function authGithub(token: string): Record<string, string> {
  return {
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader',
    GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`,
  };
}

const SURETE = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'credential.helper='];

export async function git(espace: string, args: string[], extra: Record<string, string> = {}): Promise<string> {
  try {
    const { stdout } = await run('git', [...SURETE, ...args], { cwd: espace, env: envGit(extra), maxBuffer: 10 * 1024 * 1024 });
    return stdout.trim();
  } catch (error) {
    const stderr = (error as { stderr?: string }).stderr?.trim();
    throw new Error(`git ${args[0]} : ${stderr || (error instanceof Error ? error.message : String(error))}`);
  }
}

const exists = (espace: string) => fs.existsSync(path.join(espace, '.git'));

/** Le dépôt GitHub (« proprietaire/nom ») d'une adresse de remote, ou null. */
export function githubRepoOf(url: string | null): string | null {
  const match = url?.match(/github\.com[/:]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/);
  return match ? match[1]! : null;
}

export interface EspaceInfo {
  ready: boolean;
  remote: string | null;
  /** « proprietaire/nom » si le remote est sur GitHub. */
  repo: string | null;
  defaultBranch: string | null;
  /** Les dernières branches de Hive : leur nom, la date et le sujet de leur dernier commit. */
  branches: Array<{ name: string; date: string; subject: string }>;
}

export async function infoEspace(agentId: string): Promise<EspaceInfo> {
  const espace = espaceDe(agentId);
  if (!exists(espace)) return { ready: false, remote: null, repo: null, defaultBranch: null, branches: [] };
  const remote = await git(espace, ['remote', 'get-url', 'origin']).catch(() => null);
  const lines = await git(espace, ['for-each-ref', 'refs/heads/hive/', '--sort=-committerdate', '--count=8', '--format=%(refname:short)%09%(committerdate:iso-strict)%09%(subject)']).catch(() => '');
  return {
    ready: true,
    remote,
    repo: githubRepoOf(remote),
    defaultBranch: await defaultBranch(espace, remote !== null).catch(() => null),
    branches: lines
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const [name = '', date = '', subject = ''] = line.split('\t');
        return { name, date, subject };
      }),
  };
}

/** La branche principale : celle du remote (origin/HEAD, posée par le clone), sinon main ou master. */
async function defaultBranch(espace: string, hasRemote: boolean): Promise<string> {
  if (hasRemote) {
    const head = await git(espace, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']).catch(() => '');
    if (head) return head.replace(/^origin\//, '');
  }
  for (const name of ['main', 'master']) {
    if (await git(espace, ['rev-parse', '--verify', '--quiet', `refs/heads/${name}`]).catch(() => '')) return name;
  }
  return git(espace, ['branch', '--show-current']);
}

export interface Preparation {
  /** Ce dont la branche part : origin/main, ou main sans remote. */
  base: string;
  branche: string;
  /** Une branche de récupération, si une exécution interrompue avait laissé du travail non commité. */
  recupere: string | null;
}

/** Le dépôt GitHub du projet (retenu à sa connexion) et le jeton : de quoi récupérer et pousser. */
export interface AccesGithub {
  repo: string;
  defaultBranch: string;
  token: string;
}

const urlGithub = (repo: string) => `https://github.com/${repo}.git`;
/** Pour les commandes qui parlent à GitHub : HTTPS seulement. */
const HTTPS_SEUL = ['-c', 'protocol.allow=never', '-c', 'protocol.https.allow=always'];

/**
 * Prépare une exécution : range ce qu'une exécution interrompue aurait laissé (commité sur une branche à part, rien
 * n'est jeté), récupère la branche principale à jour, et crée la branche. Avec GitHub, la branche principale vient de
 * l'adresse retenue à la connexion du projet, pas du remote du clone.
 */
export async function preparer(agentId: string, runId: number, github: AccesGithub | null): Promise<Preparation> {
  const espace = espaceDe(agentId);
  if (!exists(espace)) throw new Error(`Pas de projet pour cet agent : connecte un dépôt dans Développement (dossier attendu : ${espace}).`);
  let recupere: string | null = null;
  if (await git(espace, ['status', '--porcelain'])) {
    const current = await git(espace, ['branch', '--show-current']);
    if (!current.startsWith('hive/')) {
      recupere = `hive/recupere-${runId}`;
      await git(espace, ['switch', '-c', recupere]);
    } else recupere = current;
    await git(espace, ['add', '-A']);
    await git(espace, ['commit', '-m', 'Travail laissé par une exécution interrompue (rangé par Hive)']);
  }
  let base: string;
  if (github) {
    const principale = github.defaultBranch;
    await git(espace, [...HTTPS_SEUL, 'fetch', urlGithub(github.repo), `+refs/heads/${principale}:refs/remotes/origin/${principale}`], authGithub(github.token));
    base = `origin/${principale}`;
  } else {
    const remote = await git(espace, ['remote', 'get-url', 'origin']).catch(() => null);
    const principale = await defaultBranch(espace, remote !== null);
    base = principale;
    if (remote) {
      await git(espace, ['fetch', '--prune', 'origin']);
      base = `origin/${principale}`;
    }
  }
  const branche = `hive/execution-${runId}`;
  await git(espace, ['switch', '-C', branche, base]);
  return { base, branche, recupere };
}

export interface Bilan {
  /** La branche, si elle a des commits ; null sinon (elle est alors supprimée). */
  branche: string | null;
  commits: number;
  /** git diff --stat, depuis la base. */
  stat: string;
  /** Du travail non commité, commité par Hive à la fin. */
  enCours: boolean;
}

/** Après l'exécution : commite ce qui ne l'a pas été, compte les commits, et supprime la branche si elle est vide. */
export async function terminer(agentId: string, preparation: Preparation): Promise<Bilan> {
  const espace = espaceDe(agentId);
  const { base, branche } = preparation;
  let enCours = false;
  if (await git(espace, ['status', '--porcelain'])) {
    // Claude Code a pu changer de branche malgré la consigne : on revient sur celle de l'exécution.
    if ((await git(espace, ['branch', '--show-current'])) !== branche) await git(espace, ['switch', branche]).catch(() => undefined);
    await git(espace, ['add', '-A']);
    await git(espace, ['commit', '-m', 'Travail en cours, arrêté avant la fin (commité par Hive)']);
    enCours = true;
  }
  const commits = Number(await git(espace, ['rev-list', '--count', `${base}..${branche}`]));
  if (commits === 0) {
    await git(espace, ['switch', '--detach', base]);
    await git(espace, ['branch', '-D', branche]);
    return { branche: null, commits: 0, stat: '', enCours };
  }
  return { branche, commits, stat: await git(espace, ['diff', '--stat', `${base}...${branche}`]), enCours };
}

/** Pousse la branche sur GitHub, à l'adresse retenue à la connexion du projet. */
export async function pousser(agentId: string, branche: string, github: AccesGithub): Promise<void> {
  await git(espaceDe(agentId), [...HTTPS_SEUL, 'push', urlGithub(github.repo), `${branche}:refs/heads/${branche}`], authGithub(github.token));
}
