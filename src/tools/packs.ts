// Les paquets d'outils intégrés à Hive : du code du dépôt, qu'on peut ajouter à n'importe quel agent depuis l'interface.
// Le niveau d'accès écrit dans chaque outil est celui proposé par défaut (tu peux le changer agent par agent).
// Pour en ajouter un : écrire ses outils dans src/tools/<nom>.ts et l'ajouter à la liste ci-dessous.
import type { AnyTool } from '../core/types.ts';
import { carnetTools } from './carnet.ts';
import { franceTravailStatus, franceTravailTools } from './france-travail.ts';
import { googleDriveTools, googleStatus } from './google-drive.ts';
import { listMailAccounts } from '../core/mail.ts';
import { listDevices } from '../core/push.ts';
import { mailTools } from './mail.ts';
import { fichiersTravailTools } from './fichiers-travail.ts';
import { notifierTools } from './notifier.ts';
import { listServeurs } from '../core/serveurs.ts';
import { serveursTools } from './serveurs.ts';
import { webTools } from './web.ts';

export interface Pack {
  id: string;
  name: string;
  description: string;
  tools: AnyTool[];
  /** Prêt à l'emploi, ou ce qu'il manque. */
  status(): { ready: boolean; message?: string };
}

export const packs: Pack[] = [
  {
    id: 'carnet',
    name: 'Carnet',
    description: 'Chercher, lire et écrire dans le carnet (la mémoire partagée avec toi).',
    tools: carnetTools,
    status: () => ({ ready: true }),
  },
  {
    id: 'web',
    name: 'Web',
    description: 'Chercher sur le web et lire des pages. Exécuté par l’API Claude : 1 centime par recherche, plus les tokens lus.',
    tools: webTools,
    status: () => ({ ready: true, message: 'Exécuté par l’API Claude' }),
  },
  {
    id: 'notifications',
    name: 'Notifications',
    description: 'Prévenir l’utilisateur sur son téléphone (notifier), ou lui poser une question et attendre sa réponse (demander).',
    tools: notifierTools,
    status: () => {
      const devices = listDevices().filter((d) => d.topics.includes('agent'));
      return devices.length > 0
        ? { ready: true, message: `${devices.length} appareil${devices.length > 1 ? 's' : ''}` }
        : { ready: false, message: 'Active les notifications dans Réglages' };
    },
  },
  {
    id: 'mail',
    name: 'Mail',
    description:
      'Envoyer des mails depuis tes comptes (Google ou SMTP), avec des pièces jointes : un fichier de l’exécution (une lettre en PDF), du dossier partagé, ou écrit sur le moment. Avec ton accord par défaut.',
    tools: mailTools,
    status: () => {
      const accounts = listMailAccounts().length;
      if (accounts === 0) return { ready: false, message: 'Ajoute un compte mail' };
      return { ready: true, message: `${accounts} compte${accounts > 1 ? 's' : ''}` };
    },
  },
  {
    id: 'fichiers-travail',
    name: 'Fichiers de travail',
    description:
      'Écrire un fichier ou un PDF, lire ceux reçus des étapes d’avant (scénario) ou déposés pour l’agent, en déposer un dans le dossier partagé de Hive. Effacés à la fin de l’exécution.',
    tools: fichiersTravailTools,
    status: () => ({ ready: true }),
  },
  {
    id: 'serveurs',
    name: 'Serveurs',
    description:
      'Exécuter des commandes en SSH sur tes serveurs (Développement). Selon le serveur, chaque commande attend ton accord (question sur ton téléphone) ou s’exécute directement.',
    tools: serveursTools,
    status: () => {
      const count = listServeurs().length;
      return count > 0 ? { ready: true, message: `${count} serveur${count > 1 ? 's' : ''}` } : { ready: false, message: 'Ajoute un serveur dans Développement' };
    },
  },
  {
    id: 'google-drive',
    name: 'Google Drive',
    description: 'Chercher, lire tes fichiers Drive (Docs, Sheets, PDF, texte), créer des Google Docs et compléter des tableurs.',
    tools: googleDriveTools,
    status: () => {
      const s = googleStatus();
      if (s.connected) {
        const folder = s.folder ? ` · limité au dossier « ${s.folder.name} »` : '';
        return { ready: true, message: `${s.account ? `Connecté : ${s.account}` : 'Connecté'}${folder}` };
      }
      return { ready: false, message: s.configured ? 'Identifiant enregistré, connexion à faire' : 'À configurer' };
    },
  },
  {
    id: 'france-travail',
    name: 'France Travail',
    description: 'Chercher des offres d’emploi et lire leur détail, par l’API officielle Offres d’emploi (ton application francetravail.io).',
    tools: franceTravailTools,
    status: () => (franceTravailStatus().configured ? { ready: true, message: 'Application enregistrée' } : { ready: false, message: 'À configurer' }),
  },
];

export const getPack = (id: string): Pack | undefined => packs.find((p) => p.id === id);
