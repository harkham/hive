// Le déploiement d'un projet : une commande que tu choisis sur sa page, lancée par Hive en SSH sur un de tes serveurs
// (src/core/serveurs.ts) chaque fois que le travail de Claude Code arrive dans la branche principale : pull request
// fusionnée par Hive, ou poussé directement. Jamais pour une pull request à relire : c'est toi qui fusionnes, et Hive
// ne déploie rien. C'est la commande qui récupère le code (git pull…) et le met en ligne ; Hive ne fait que la lancer.
import { deploiementDe } from './projets.ts';
import type { Publication } from './publication.ts';
import { executer, getServeur } from './serveurs.ts';

export const DELAI_DEPLOIEMENT_MS = 15 * 60_000;
const MAX_SORTIE = 3000;

export interface Deploiement {
  serveur: string;
  commande: string;
  ok: boolean;
  /** Le code de sortie (null si elle n'a pas pu se lancer, ou a été coupée). */
  code: number | null;
  /** Coupée parce qu'elle dépassait le délai. */
  delai: boolean;
  duree_s: number;
  /** La fin de sa sortie (stdout puis stderr), ou ce qui l'a empêchée. */
  sortie: string;
}

/**
 * Déploie si le travail est arrivé dans la branche principale et qu'un déploiement est réglé ; null sinon. Ne lève pas
 * d'erreur : le travail est déjà dans la branche principale, un déploiement raté ne doit rien défaire.
 */
export async function deployerApres(agentId: string, publication: Publication, signal?: AbortSignal): Promise<Deploiement | null> {
  if (publication.etat === 'pr') return null;
  const reglage = deploiementDe(agentId);
  if (!reglage) return null;
  const debut = Date.now();
  const serveur = getServeur(reglage.serveur);
  const resultat = (r: Pick<Deploiement, 'ok' | 'code' | 'delai' | 'sortie'>): Deploiement => ({
    serveur: serveur?.name ?? `serveur n°${reglage.serveur}`,
    commande: reglage.commande,
    duree_s: Math.round((Date.now() - debut) / 1000),
    ...r,
  });
  const refus = (sortie: string) => resultat({ ok: false, code: null, delai: false, sortie });
  if (!serveur) return refus('Ce serveur n’existe plus : choisis-en un autre dans les réglages du projet.');
  // Un serveur « avec ton accord » : chaque commande attend ta réponse, et personne n'est là pour la donner.
  if (serveur.mode === 'accord') return refus(`${serveur.name} demande ton accord pour chaque commande : pas de déploiement automatique. Passe-le en automatique dans Développement, ou déploie toi-même.`);
  if (signal?.aborted) return refus('Exécution arrêtée avant le déploiement : rien n’a été lancé.');
  try {
    const s = await executer(serveur, reglage.commande, { delaiMs: DELAI_DEPLOIEMENT_MS, signal });
    const arrete = s.interrompue && signal?.aborted === true;
    const sortie = [s.stdout.trim(), s.stderr.trim(), arrete ? 'Arrêté pendant le déploiement.' : ''].filter(Boolean).join('\n').slice(-MAX_SORTIE);
    return resultat({ ok: s.code === 0 && !s.interrompue, code: s.code, delai: s.interrompue && !arrete, sortie });
  } catch (error) {
    return refus(error instanceof Error ? error.message : String(error));
  }
}

/** « sur Nipogi : réussi en 42 s », « sur Nipogi : raté (code 1, 42 s) », « sur Nipogi : arrêté au bout de 15 min ». */
export function decrireDeploiement(d: Deploiement): string {
  if (d.delai) return `sur ${d.serveur} : arrêté au bout de ${Math.round(DELAI_DEPLOIEMENT_MS / 60_000)} min`;
  return d.ok ? `sur ${d.serveur} : réussi en ${d.duree_s} s` : `sur ${d.serveur} : raté (code ${d.code ?? 'aucun'}, ${d.duree_s} s)`;
}

/** Le déploiement pour un bilan (Markdown) : une ligne, et la fin de la sortie s'il a raté. */
export function sectionDeploiement(d: Deploiement): string {
  const ligne = `**Déploiement** ${decrireDeploiement(d)}.`;
  return d.ok || !d.sortie ? ligne : `${ligne}\n\n\`\`\`\n${d.sortie}\n\`\`\``;
}
