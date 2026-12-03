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
/** Le HOME des commandes git de Hive : hors des espaces de travail (que Claude Code peut modifier). */
const homeGit = () => path.join(config.dataDir, 'git-home');

export const IDENTITE_GIT = {
  GIT_AUTHOR_NAME: 'Hive (Claude Code)',
  GIT_AUTHOR_EMAIL: 'hive@localhost',
  GIT_COMMITTER_NAME: 'Hive (Claude Code)',
  GIT_COMMITTER_EMAIL: 'hive@localhost',
};

/** L'environnement des commandes git de Hive : construit de zéro, sans .env ni configuration personnelle. */
export function envGit(extra: Record<string, string> = {}): Record<string, string> {
  const home = extra.HOME ?? homeGit();
  fs.mkdirSync(home, { recursive: true });
  return {
    PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
    HOME: home,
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

const SURETE = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'credential.helper=', '-c', 'protocol.ext.allow=never'];

export async function git(espace: string, args: string[], extra: Record<string, string> = {}): Promise<string> {
  try {
    const { stdout } = await run('git', [...SURETE, ...args], { cwd: espace, env: envGit(extra), maxBuffer: 10 * 1024 * 1024 });
    return stdout.trim();
  } catch (error) {
    const stderr = (error as { stderr?: string }).stderr?.trim();
    throw new Error(`git ${args[0]} : ${stderr || (error instanceof Error ? error.message : String(error))}`);
  }
}

/** Un vrai dossier (pas un lien symbolique, qui pourrait mener hors des espaces de travail). */
function vraiDossier(chemin: string): boolean {
  try {
    const stat = fs.lstatSync(chemin);
    return stat.isDirectory() && !stat.isSymbolicLink();
  } catch {
    return false;
  }
}

const exists = (espace: string) => vraiDossier(espace) && vraiDossier(path.join(espace, '.git'));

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
  /** La branche principale n'a pas pu être mise à jour (dépôt privé sans jeton…) : on part de la dernière connue. */
  avertissement: string | null;
}

/** Le dépôt GitHub du projet (retenu à sa connexion) et le jeton : de quoi récupérer et pousser. */
export interface AccesGithub {
  repo: string;
  defaultBranch: string;
  token: string;
}

const urlGithub = (repo: string) => `https://github.com/${repo}.git`;
/** Pour les commandes qui parlent au réseau : HTTPS seulement, certificat vérifié, sans proxy. */
const HTTPS_SEUL = ['-c', 'protocol.allow=never', '-c', 'protocol.https.allow=always', '-c', 'http.sslVerify=true', '-c', 'http.proxy='];

/**
 * Remet le dépôt dans un état connu avant que Hive y lance git : Claude Code a pu écrire dans .git/config (un filtre
 * exécuté au « git add », un programme de signature au commit, un proxy ou une réécriture d'adresse au push…). La
 * configuration est réécrite d'après un modèle fixe (seule l'adresse HTTPS du remote est gardée), et les attributs
 * locaux sont effacés.
 */
async function assainir(espace: string): Promise<void> {
  const dotGit = path.join(espace, '.git');
  if (!exists(espace)) throw new Error(`${espace} n’est pas un dépôt (ou passe par un lien symbolique) : espace de travail refusé.`);
  // Un lien dans .git ferait écrire Hive hors de l'espace de travail (la configuration, les objets, l'index…).
  const liens = fs.readdirSync(dotGit, { withFileTypes: true }).filter((e) => e.isSymbolicLink());
  if (liens.length) throw new Error(`Lien symbolique dans .git (${liens.map((e) => e.name).join(', ')}) : espace de travail refusé.`);
  if (fs.existsSync(path.join(dotGit, 'info')) && !vraiDossier(path.join(dotGit, 'info'))) fs.rmSync(path.join(dotGit, 'info'), { force: true });
  const lire = (key: string) => git(espace, ['config', '--file', path.join(dotGit, 'config'), '--get', key]).catch(() => '');
  const url = await lire('remote.origin.url');
  const sha256 = (await lire('extensions.objectformat')) === 'sha256';
  const lignes = ['[core]', `\trepositoryformatversion = ${sha256 ? 1 : 0}`, '\tfilemode = true', '\tbare = false', '\tlogallrefupdates = true'];
  if (sha256) lignes.push('[extensions]', '\tobjectformat = sha256');
  if (/^https:\/\/[^\s"\\]+$/.test(url)) lignes.push('[remote "origin"]', `\turl = ${url}`, '\tfetch = +refs/heads/*:refs/remotes/origin/*');
  // Écrite à côté puis renommée : rien ne suit un lien qu'on aurait glissé entre-temps.
  const temporaire = path.join(dotGit, `config.hive-${process.pid}`);
  fs.writeFileSync(temporaire, `${lignes.join('\n')}\n`, { flag: 'wx' });
  fs.renameSync(temporaire, path.join(dotGit, 'config'));
  fs.rmSync(path.join(dotGit, 'info', 'attributes'), { force: true });
}

/** Sort d'un rebase, d'un merge, d'un cherry-pick ou d'un revert laissé en cours : le travail reste dans l'arbre. */
async function quitterOperations(espace: string): Promise<void> {
  const dotGit = path.join(espace, '.git');
  const operations: Array<[string[], string]> = [
    [['rebase-merge', 'rebase-apply'], 'rebase'],
    [['MERGE_HEAD'], 'merge'],
    [['CHERRY_PICK_HEAD'], 'cherry-pick'],
    [['REVERT_HEAD'], 'revert'],
  ];
  for (const [marques, commande] of operations) {
    if (!marques.some((m) => fs.existsSync(path.join(dotGit, m)))) continue;
    await git(espace, [commande, '--quit']).catch(() => undefined);
    for (const m of marques) fs.rmSync(path.join(dotGit, m), { recursive: true, force: true });
  }
}

const sale = async (espace: string) => (await git(espace, ['status', '--porcelain'])) !== '';

/** Le projet a-t-il son clone ? */
export const espacePret = (agentId: string) => exists(espaceDe(agentId));

/**
 * Prépare une exécution : range ce qu'une exécution interrompue aurait laissé (commité sur une branche à part, rien
 * n'est jeté), récupère la branche principale à jour, et crée la branche. Avec GitHub, la branche principale vient de
 * l'adresse retenue à la connexion du projet, pas du remote du clone.
 */
export async function preparer(agentId: string, branche: string, github: AccesGithub | null): Promise<Preparation> {
  const espace = espaceDe(agentId);
  if (!exists(espace)) throw new Error(`Pas de projet pour cet agent : connecte un dépôt dans Développement (dossier attendu : ${espace}).`);
  await assainir(espace);
  await quitterOperations(espace);
  let recupere: string | null = null;
  if (await sale(espace)) {
    const current = await git(espace, ['branch', '--show-current']);
    if (!current.startsWith('hive/')) {
      recupere = `hive/recupere-${branche.replace(/^hive\//, '')}`;
      await git(espace, ['switch', '-c', recupere]);
    } else recupere = current;
    await git(espace, ['add', '-A']);
    await git(espace, ['commit', '-m', 'Travail laissé par une exécution interrompue (rangé par Hive)']);
  }
  let base: string;
  let avertissement: string | null = null;
  if (github) {
    const principale = github.defaultBranch;
    await git(espace, [...HTTPS_SEUL, 'fetch', urlGithub(github.repo), `+refs/heads/${principale}:refs/remotes/origin/${principale}`], authGithub(github.token));
    base = `origin/${principale}`;
  } else {
    const remote = await git(espace, ['remote', 'get-url', 'origin']).catch(() => null);
    const principale = await defaultBranch(espace, remote !== null);
    base = principale;
    if (remote) {
      // Sans jeton (dépôt privé) ou sans réseau : on part de la dernière version connue de la branche principale.
      await git(espace, [...HTTPS_SEUL, 'fetch', '--prune', 'origin']).catch((error: Error) => {
        avertissement = `Branche principale pas mise à jour (${error.message.split('\n')[0]}) : départ de la dernière version connue.`;
      });
      if (await git(espace, ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${principale}`]).catch(() => '')) base = `origin/${principale}`;
    }
  }
  await git(espace, ['switch', '-C', branche, base]);
  return { base, branche, recupere, avertissement };
}

export interface Bilan {
  /** La branche, si elle a des commits ; null sinon (elle est alors supprimée). */
  branche: string | null;
  commits: number;
  /** git diff --stat, depuis la base. */
  stat: string;
  /** Du travail non commité, commité par Hive à la fin. */
  enCours: boolean;
  /** Du travail laissé hors de la branche de l'exécution (Claude Code en a changé), commité à part. */
  recupere: string | null;
}

/** Après l'exécution : commite ce qui ne l'a pas été, compte les commits, et supprime la branche si elle est vide. */
export async function terminer(agentId: string, preparation: Preparation): Promise<Bilan> {
  const espace = espaceDe(agentId);
  const { base, branche } = preparation;
  await assainir(espace);
  await quitterOperations(espace);
  // Claude Code a pu changer de branche malgré la consigne (ou s'arrêter sur une HEAD détachée) : son travail non
  // commité va sur une branche à part, puis on revient sur celle de l'exécution.
  let recupere: string | null = null;
  if ((await git(espace, ['branch', '--show-current'])) !== branche) {
    if (await sale(espace)) {
      recupere = `${branche}-recupere`;
      await git(espace, ['switch', '-C', recupere]);
      await git(espace, ['add', '-A']);
      await git(espace, ['commit', '-m', 'Travail laissé hors de la branche de l’exécution (rangé par Hive)']);
    }
    await git(espace, ['switch', branche]).catch(() => undefined);
  }
  if (!(await git(espace, ['rev-parse', '--verify', '--quiet', `refs/heads/${branche}`]).catch(() => ''))) {
    return { branche: null, commits: 0, stat: '', enCours: false, recupere };
  }
  let enCours = false;
  if (await sale(espace)) {
    await git(espace, ['add', '-A']);
    await git(espace, ['commit', '-m', 'Travail en cours, arrêté avant la fin (commité par Hive)']);
    enCours = true;
  }
  const commits = Number(await git(espace, ['rev-list', '--count', `${base}..${branche}`]));
  if (commits === 0) {
    await git(espace, ['switch', '--detach', base]);
    await git(espace, ['branch', '-D', branche]);
    return { branche: null, commits: 0, stat: '', enCours, recupere };
  }
  return { branche, commits, stat: await git(espace, ['diff', '--stat', `${base}...${branche}`]), enCours, recupere };
}

/**
 * Pousse le travail de la branche directement sur la branche principale de GitHub, sans jamais forcer : si elle a bougé
 * depuis le début du travail, GitHub refuse (et rien n'est perdu).
 */
export async function pousserSurPrincipale(agentId: string, branche: string, github: AccesGithub): Promise<void> {
  const espace = espaceDe(agentId);
  await assainir(espace);
  await git(espace, [...HTTPS_SEUL, 'push', urlGithub(github.repo), `${branche}:refs/heads/${github.defaultBranch}`], authGithub(github.token));
}

/**
 * Après la vérification : ce qu'elle a laissé (un build, des fichiers de rapport) est effacé, les commits ne bougent pas.
 * Les fichiers ignorés par git (node_modules…) restent.
 */
export async function remettreAuPropre(agentId: string): Promise<void> {
  const espace = espaceDe(agentId);
  await assainir(espace);
  if (!(await sale(espace))) return;
  await git(espace, ['reset', '--hard', '-q']);
  await git(espace, ['clean', '-fdq']);
}

/** Pousse la branche sur GitHub, à l'adresse retenue à la connexion du projet. */
export async function pousser(agentId: string, branche: string, github: AccesGithub): Promise<void> {
  const espace = espaceDe(agentId);
  await assainir(espace);
  await git(espace, [...HTTPS_SEUL, 'push', urlGithub(github.repo), `${branche}:refs/heads/${branche}`], authGithub(github.token));
}

// ---- La vue du dépôt (page du projet)

export interface VueDepot {
  pret: boolean;
  principale: string | null;
  /** Ce dont partent les branches : origin/main, ou main sans remote. */
  base: string | null;
  /** git status --porcelain ; null pendant que Claude Code travaille (Hive n'y lit rien qui puisse le gêner). */
  modifications: string[] | null;
  /** Les branches de Hive, les plus récentes d'abord, et leur nombre de commits depuis la base. */
  branches: Array<{ nom: string; date: string; sujet: string; commits: number }>;
  /** Les derniers commits de la branche principale (telle que connue localement). */
  commits: Array<{ sha: string; date: string; auteur: string; sujet: string }>;
}

/**
 * L'état du dépôt, pour la page du projet. Rien n'y est écrit : lectures seulement, sans verrou optionnel (un git
 * status ne doit pas faire échouer un commit de Claude Code). Pendant qu'il travaille, ni configuration réécrite ni
 * git status (qui pourrait exécuter un filtre déclaré par le dépôt) : seulement les références et l'historique.
 */
export async function vueDepot(agentId: string, enCours: boolean): Promise<VueDepot> {
  const espace = espaceDe(agentId);
  if (!exists(espace)) return { pret: false, principale: null, base: null, modifications: null, branches: [], commits: [] };
  const lire = (args: string[]) => git(espace, args, { GIT_OPTIONAL_LOCKS: '0' }).catch(() => '');
  let modifications: string[] | null = null;
  if (!enCours) {
    await assainir(espace);
    modifications = (await lire(['status', '--porcelain'])).split('\n').filter(Boolean);
  }
  const remote = await lire(['remote', 'get-url', 'origin']);
  const principale = await defaultBranch(espace, remote !== '').catch(() => null);
  const base = principale && remote && (await lire(['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${principale}`])) ? `origin/${principale}` : principale;
  const lignes = (await lire(['for-each-ref', 'refs/heads/hive/', '--sort=-committerdate', '--count=20', '--format=%(refname:short)%09%(committerdate:iso-strict)%09%(subject)']))
    .split('\n')
    .filter(Boolean);
  const branches = await Promise.all(
    lignes.map(async (ligne) => {
      const [nom = '', date = '', sujet = ''] = ligne.split('\t');
      const commits = base ? Number(await lire(['rev-list', '--count', `${base}..${nom}`])) || 0 : 0;
      return { nom, date, sujet, commits };
    }),
  );
  const commits = base
    ? (await lire(['log', '-8', '--format=%h%x09%cI%x09%an%x09%s', base]))
        .split('\n')
        .filter(Boolean)
        .map((ligne) => {
          const [sha = '', date = '', auteur = '', sujet = ''] = ligne.split('\t');
          return { sha, date, auteur, sujet };
        })
    : [];
  return { pret: true, principale, base, modifications, branches, commits };
}
