// Le paquet Serveurs : un agent exécute des commandes en SSH sur les serveurs déclarés dans Outils → Serveurs.
// Chaque serveur a son mode. « Avec ton accord » : chaque commande t'est posée en question (notification et « À
// valider »), l'agent attend ta réponse puis reçoit la sortie. Impossible là où personne ne peut attendre (le chat, une
// tâche confiée) : la commande est alors refusée. « Automatique » : elle s'exécute directement.
// En simulation, rien ne s'exécute (niveau « écriture »). L'accès de chaque serveur (limité, ou complet avec sudo sans
// mot de passe) est dit à l'agent dans serveurs_liste.
import { executer, listServeurs, serveurNomme } from '../core/serveurs.ts';
import { defineTool, z } from '../sdk.ts';

export const serveursListe = defineTool({
  name: 'serveurs_liste',
  description:
    'Liste les serveurs joignables en SSH (nom, adresse, utilisateur, si chaque commande demande l’accord de l’utilisateur, et l’accès : limité, ou complet avec sudo sans mot de passe).',
  input: z.object({}),
  access: 'lecture',
  run: () => {
    const serveurs = listServeurs();
    if (serveurs.length === 0) return 'Aucun serveur : l’utilisateur peut en ajouter dans Outils → Serveurs.';
    return serveurs
      .map(
        (s) =>
          `- ${s.name} : ${s.username}@${s.host}${s.port === 22 ? '' : `:${s.port}`} (${s.mode === 'accord' ? 'chaque commande demande son accord' : 'commandes directes'} ; ${s.acces === 'complet' ? 'accès complet : sudo -n, sans mot de passe' : 'accès limité : pas de sudo'})`,
      )
      .join('\n');
  },
});

export const serveurCommande = defineTool({
  name: 'serveur_commande',
  description:
    'Exécute une commande shell sur un serveur en SSH et renvoie sa sortie (code de sortie, stdout, stderr). ' +
    'Une commande à la fois, non interactive (pas d’éditeur, rien qui attende une saisie). ' +
    'Sur un serveur en accès complet (voir serveurs_liste), préfixe par sudo -n ce qui demande les droits root ; en accès limité, pas de sudo. ' +
    'Sur un serveur « avec accord », l’utilisateur reçoit la commande et ta raison, et décide : sois précis et explique pourquoi.',
  input: z.object({
    serveur: z.string().min(1).describe('Le nom du serveur (voir serveurs_liste)'),
    commande: z.string().min(1).max(4000).describe('La commande shell à exécuter'),
    raison: z.string().min(1).max(300).describe('Pourquoi cette commande, en une phrase (montrée à l’utilisateur)'),
    delai_minutes: z.number().int().min(1).max(30).default(2).describe('Délai maximum, en minutes (2 par défaut)'),
  }),
  access: 'ecriture',
  acts: true,
  preview: ({ serveur, commande }) => `Sur ${serveur} : ${commande}`,
  run: async ({ serveur: nom, commande, raison, delai_minutes }, ctx) => {
    const serveur = serveurNomme(nom);
    if (!serveur) throw new Error(`Serveur inconnu : ${nom}. Serveurs : ${listServeurs().map((s) => s.name).join(', ') || 'aucun'}.`);
    if (serveur.mode === 'accord' && !ctx.approved) {
      if (!ctx.askUser) {
        throw new Error(
          `${serveur.name} demande l’accord de l’utilisateur pour chaque commande, ce qui n’est pas possible ici (chat ou tâche confiée). Donne-lui la commande dans ta réponse.`,
        );
      }
      const reponse = await ctx.askUser(`Exécuter sur ${serveur.name} (${serveur.username}@${serveur.host}) ?\n\n${commande}\n\nPourquoi : ${raison}`, ['Exécuter', 'Refuser']);
      if (reponse === null) return 'Pas de réponse à temps : la commande n’a pas été exécutée.';
      if (reponse !== 'Exécuter') return `L’utilisateur a refusé${reponse === 'Refuser' ? '' : ` : « ${reponse} »`}. La commande n’a pas été exécutée.`;
    }
    ctx.log(`${serveur.name} : ${commande}`);
    const sortie = await executer(serveur, commande, { delaiMs: delai_minutes * 60_000, signal: ctx.signal });
    return [
      sortie.interrompue ? `Interrompue (délai de ${delai_minutes} min dépassé, ou exécution arrêtée).` : `Code de sortie : ${sortie.code}`,
      sortie.stdout.trim() ? `stdout :\n${sortie.stdout.trimEnd()}` : 'stdout : (vide)',
      sortie.stderr.trim() ? `stderr :\n${sortie.stderr.trimEnd()}` : null,
    ]
      .filter(Boolean)
      .join('\n\n');
  },
});

export const serveursTools = [serveursListe, serveurCommande];
