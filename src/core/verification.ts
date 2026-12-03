// La vérification d'un projet : la commande que tu choisis sur sa page (« pnpm install --frozen-lockfile && pnpm test »),
// lancée par Hive lui-même après le travail de Claude Code, au même endroit que lui (son conteneur sur le serveur).
// Toujours de la même façon : l'entrée fermée (rien ne peut attendre le clavier), CI=true (la convention des outils
// pour « personne n'est là »), et au-delà de DELAI_VERIFICATION_MS, elle est tuée avec tout ce qu'elle a lancé.
import { envGit, espaceDe, remettreAuPropre } from './espaces.ts';
import { lancerCommande } from './lanceur.ts';

export const DELAI_VERIFICATION_MS = 10 * 60_000;
const MAX_SORTIE = 12_000;

export interface Verification {
  commande: string;
  ok: boolean;
  /** Le code de sortie (null si elle a été tuée). */
  code: number | null;
  /** Arrêtée parce qu'elle dépassait le délai. */
  delai: boolean;
  duree_s: number;
  /** La fin de sa sortie (stdout et stderr mêlés). */
  sortie: string;
}

/** Lance la vérification dans l'espace du projet ; l'espace est remis au propre ensuite. Ne lève pas d'erreur. */
export function verifier(agentId: string, commande: string, signal?: AbortSignal, delaiMs = DELAI_VERIFICATION_MS): Promise<Verification> {
  const debut = Date.now();
  let sortie = '';
  const garder = (texte: string) => {
    sortie = (sortie + texte).slice(-MAX_SORTIE);
  };
  return new Promise<Verification>((resolve) => {
    const finir = (code: number | null, delai: boolean, message?: string) => {
      signal?.removeEventListener('abort', surArret);
      if (message) garder(`\n${message}`);
      resolve({ commande, ok: code === 0, code, delai, duree_s: Math.round((Date.now() - debut) / 1000), sortie: sortie.trim() });
    };
    const processus = lancerCommande(
      { cwd: espaceDe(agentId), commande, env: envGit({ CI: 'true' }), delaiMs },
      {
        ligne: (ligne) => garder(`${ligne}\n`),
        erreur: garder,
        fin: (code, delai) => finir(code, delai ?? false),
        echec: (error) => finir(null, false, `Vérification impossible à lancer : ${error.message}`),
      },
    );
    const surArret = () => processus.arreter();
    signal?.addEventListener('abort', surArret, { once: true });
  }).then(async (resultat) => {
    await remettreAuPropre(agentId).catch(() => undefined);
    return resultat;
  });
}

/** « réussie en 42 s », « échouée (code 1, 42 s) », « arrêtée au bout de 10 min ». */
export function decrireVerification(v: Verification): string {
  if (v.delai) return `arrêtée au bout de ${Math.round(DELAI_VERIFICATION_MS / 60_000)} min`;
  return v.ok ? `réussie en ${v.duree_s} s` : `échouée (code ${v.code ?? 'aucun'}, ${v.duree_s} s)`;
}
