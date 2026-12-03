// GitHub pour la section Développement : ton jeton d'accès (coffre), les dépôts qu'il ouvre, et les pull requests que
// Hive ouvre après le travail de Claude Code. Un jeton « fine-grained », limité aux dépôts choisis, avec Contents et
// Pull requests en écriture, suffit (et surtout pas Workflows, qui permettrait de lire les secrets des Actions).
import { deleteSecret, getSecret, setSecret } from './vault.ts';

const TOKEN = 'github.token';
const API = 'https://api.github.com';

export function githubToken(): string | undefined {
  return getSecret(TOKEN);
}

async function call<T>(method: string, url: string, token: string, body?: unknown): Promise<T> {
  const response = await fetch(`${API}${url}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      'user-agent': 'hive',
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  const data = (await response.json().catch(() => ({}))) as T & { message?: string; errors?: Array<{ message?: string }> };
  if (!response.ok) {
    const detail = [data.message, ...(data.errors ?? []).map((e) => e.message)].filter(Boolean).join(' : ');
    throw Object.assign(new Error(`GitHub (${response.status}) : ${detail || response.statusText}`), { status: response.status });
  }
  return data;
}

/** Vérifie le jeton auprès de GitHub, puis le range dans le coffre. Renvoie le compte. */
export async function saveGithubToken(token: string): Promise<string> {
  const value = token.trim();
  if (!value) throw Object.assign(new Error('Jeton vide.'), { statusCode: 400 });
  const user = await call<{ login: string }>('GET', '/user', value).catch((error: Error & { status?: number }) => {
    throw Object.assign(new Error(error.status === 401 ? 'GitHub refuse ce jeton (expiré ou mal copié).' : error.message), { statusCode: 400 });
  });
  setSecret(TOKEN, value);
  return user.login;
}

export function forgetGithubToken(): void {
  deleteSecret(TOKEN);
}

export async function githubAccount(): Promise<string | null> {
  const token = githubToken();
  if (!token) return null;
  return (await call<{ login: string }>('GET', '/user', token)).login;
}

export interface GithubRepo {
  fullName: string;
  description: string | null;
  private: boolean;
  defaultBranch: string;
  pushedAt: string | null;
  url: string;
}

/** Les dépôts que le jeton ouvre, les plus récemment poussés d'abord (300 au plus). */
export async function listGithubRepos(): Promise<GithubRepo[]> {
  const token = githubToken();
  if (!token) throw Object.assign(new Error('Ajoute d’abord ton jeton GitHub.'), { statusCode: 400 });
  const repos: GithubRepo[] = [];
  for (let page = 1; page <= 3; page++) {
    const batch = await call<Array<Record<string, any>>>('GET', `/user/repos?per_page=100&page=${page}&sort=pushed`, token);
    repos.push(
      ...batch.map((r) => ({
        fullName: r.full_name,
        description: r.description ?? null,
        private: Boolean(r.private),
        defaultBranch: r.default_branch,
        pushedAt: r.pushed_at ?? null,
        url: r.html_url,
      })),
    );
    if (batch.length < 100) break;
  }
  return repos;
}

export async function getGithubRepo(fullName: string): Promise<GithubRepo> {
  const token = githubToken();
  if (!token) throw Object.assign(new Error('Ajoute d’abord ton jeton GitHub.'), { statusCode: 400 });
  const r = await call<Record<string, any>>('GET', `/repos/${fullName}`, token);
  return { fullName: r.full_name, description: r.description ?? null, private: Boolean(r.private), defaultBranch: r.default_branch, pushedAt: r.pushed_at ?? null, url: r.html_url };
}

/** Ouvre la pull request de la branche (ou retrouve celle déjà ouverte). */
export async function openPullRequest(input: { repo: string; head: string; base: string; title: string; body: string }): Promise<{ number: number; url: string }> {
  const token = githubToken();
  if (!token) throw new Error('Pas de jeton GitHub.');
  try {
    const pr = await call<{ number: number; html_url: string }>('POST', `/repos/${input.repo}/pulls`, token, input);
    return { number: pr.number, url: pr.html_url };
  } catch (error) {
    if ((error as { status?: number }).status !== 422) throw error;
    const owner = input.repo.split('/')[0];
    const [existing] = await call<Array<{ number: number; html_url: string }>>('GET', `/repos/${input.repo}/pulls?head=${owner}:${encodeURIComponent(input.head)}&state=open`, token);
    if (!existing) throw error;
    return { number: existing.number, url: existing.html_url };
  }
}

export interface EtatPullRequest {
  numero: number;
  url: string;
  branche: string;
  etat: 'ouverte' | 'fusionnee' | 'fermee';
  titre: string;
}

/** Les pull requests des branches de Hive (hive/…), ouvertes ou non, les plus récentes d'abord (100 au plus). */
export async function pullRequestsHive(repo: string): Promise<EtatPullRequest[]> {
  const token = githubToken();
  if (!token) throw Object.assign(new Error('Pas de jeton GitHub.'), { statusCode: 400 });
  const prs = await call<Array<Record<string, any>>>('GET', `/repos/${repo}/pulls?state=all&per_page=100&sort=created&direction=desc`, token);
  return prs
    .filter((pr) => String(pr.head?.ref ?? '').startsWith('hive/'))
    .map((pr) => ({ numero: pr.number, url: pr.html_url, branche: pr.head.ref, etat: pr.merged_at ? 'fusionnee' : pr.state === 'open' ? 'ouverte' : 'fermee', titre: pr.title }));
}

/** Les branches de Hive (hive/…) présentes sur GitHub (300 au plus). */
export async function branchesHiveSurGithub(repo: string): Promise<string[]> {
  const token = githubToken();
  if (!token) throw Object.assign(new Error('Pas de jeton GitHub.'), { statusCode: 400 });
  const noms: string[] = [];
  for (let page = 1; page <= 3; page++) {
    const lot = await call<Array<{ name: string }>>('GET', `/repos/${repo}/branches?per_page=100&page=${page}`, token);
    noms.push(...lot.map((b) => b.name).filter((n) => n.startsWith('hive/')));
    if (lot.length < 100) break;
  }
  return noms;
}

/** Fusionne la pull request (en un seul commit, « squash »). Lève une erreur si GitHub refuse (conflit, vérifications…). */
export async function fusionnerPullRequest(repo: string, numero: number, titre: string): Promise<void> {
  const token = githubToken();
  if (!token) throw new Error('Pas de jeton GitHub.');
  const essayer = () => call('PUT', `/repos/${repo}/pulls/${numero}/merge`, token, { merge_method: 'squash', commit_title: `${titre} (#${numero})` });
  try {
    await essayer();
  } catch (error) {
    // Juste après l'ouverture, GitHub peut ne pas avoir fini de vérifier qu'elle est fusionnable : un second essai.
    if ((error as { status?: number }).status !== 405) throw error;
    await new Promise((r) => setTimeout(r, 3000));
    await essayer();
  }
}
