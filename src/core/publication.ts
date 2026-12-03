// Publier le travail de Claude Code sur GitHub : pousser la branche (à l'adresse retenue à la connexion du projet) et
// ouvrir sa pull request, ou retrouver celle déjà ouverte. Utilisé à la fin d'un travail (harnais) et par le bouton
// « Publier » de la page du projet, pour une branche restée dans l'espace de travail.
import { espaceDe, git, pousser, pousserSurPrincipale, type AccesGithub } from './espaces.ts';
import { fusionnerPullRequest, openPullRequest } from './github.ts';

export async function publierBranche(
  agentId: string,
  github: AccesGithub,
  branche: string,
  options: { titre: string; corps: string },
): Promise<{ number: number; url: string }> {
  await pousser(agentId, branche, github);
  // Un seul commit : son sujet fait le titre de la pull request ; sinon, le titre donné.
  const sujets = (await git(espaceDe(agentId), ['log', '--format=%s', `origin/${github.defaultBranch}..${branche}`]).catch(() => '')).split('\n').filter(Boolean);
  return openPullRequest({
    repo: github.repo,
    head: branche,
    base: github.defaultBranch,
    title: sujets.length === 1 ? sujets[0]! : options.titre,
    body: options.corps,
  });
}

/** Une publication refusée par GitHub, dite avec ce qu'il faut corriger quand c'est le jeton. */
export function explicationPublication(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (/403|Permission to .* denied|not accessible by personal access token/i.test(message)) {
    return 'GitHub refuse l’écriture : le jeton peut lire ce dépôt mais pas y écrire. Sur GitHub, dans les réglages du jeton, mets Contents et Pull requests en lecture et écriture, puis « Publier » sur la page du projet.';
  }
  return message;
}

/** Ce qui se passe après le travail : une pull request à relire, fusionnée par Hive, ou poussé sur la branche principale. */
export type ModePublication = 'pr' | 'fusion' | 'main';

export interface Publication {
  /** pr : une pull request attend ta relecture ; fusionnee ou principale : le travail est dans la branche principale. */
  etat: 'pr' | 'fusionnee' | 'principale';
  pr?: { number: number; url: string };
  /** Ce qui n'a pas pu se faire comme le mode le voulait (main a bougé, fusion refusée…), dit simplement. */
  note?: string;
}

/**
 * Publier le travail d'une branche selon le mode du projet. Dans tous les cas, rien n'est forcé : si la branche
 * principale a bougé ou si GitHub refuse la fusion, une pull request attend ta décision.
 */
export async function publierTravail(
  agentId: string,
  github: AccesGithub,
  branche: string,
  options: { titre: string; corps: string; mode: ModePublication },
): Promise<Publication> {
  if (options.mode === 'main') {
    try {
      await pousserSurPrincipale(agentId, branche, github);
      return { etat: 'principale' };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/403|denied|not accessible/i.test(message)) throw error;
      const pr = await publierBranche(agentId, github, branche, options);
      return { etat: 'pr', pr, note: `${github.defaultBranch} a bougé (ou refuse les envois directs) : pull request ouverte à la place.` };
    }
  }
  const pr = await publierBranche(agentId, github, branche, options);
  if (options.mode !== 'fusion') return { etat: 'pr', pr };
  try {
    await fusionnerPullRequest(github.repo, pr.number, options.titre);
    return { etat: 'fusionnee', pr };
  } catch (error) {
    return { etat: 'pr', pr, note: `Fusion refusée par GitHub (${error instanceof Error ? error.message : String(error)}) : la pull request attend ta décision.` };
  }
}
