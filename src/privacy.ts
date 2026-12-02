// La page publique des règles de confidentialité (/confidentialite), ouverte sans connexion. Google la demande pour
// publier l'application OAuth (Branding : « règles de confidentialité ») ; chaque installation l'a sur son propre domaine,
// celui de son adresse de retour. Elle décrit ce que fait le logiciel, pas une personne : Hive est auto-hébergé.
import { config } from './config.ts';

const escape = (text: string) => text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

export function privacyPage(): string {
  const url = escape(config.publicUrl);
  return `<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Hive · Règles de confidentialité</title>
<style>
  :root { color-scheme: light dark; --ink: #1d1b16; --muted: #5d584c; --bg: #fbfaf7; --line: #e4e0d6; }
  @media (prefers-color-scheme: dark) { :root { --ink: #ece8de; --muted: #a8a294; --bg: #16150f; --line: #2e2c25; } }
  body { margin: 0; background: var(--bg); color: var(--ink); font: 16px/1.6 system-ui, -apple-system, 'Segoe UI', sans-serif; }
  main { max-width: 42rem; margin: 0 auto; padding: 48px 20px 64px; }
  h1 { font-size: 1.7rem; line-height: 1.2; margin: 0 0 4px; }
  h2 { font-size: 1.1rem; margin: 32px 0 8px; padding-top: 16px; border-top: 1px solid var(--line); }
  p, li { color: var(--ink); }
  .lead { color: var(--muted); margin-top: 0; }
  a { color: inherit; }
  ul { padding-left: 1.2rem; }
</style>
</head>
<body>
<main>
<h1>Règles de confidentialité</h1>
<p class="lead">Hive, à l’adresse ${url}</p>

<p>Hive est une plateforme d’agents personnels, installée et hébergée par une seule personne sur son propre serveur.
Il n’y a pas de service central : les données restent sur le serveur de cette installation, et l’auteur du logiciel
n’en reçoit aucune.</p>

<h2>Ce que Hive fait avec un compte Google</h2>
<p>Seulement si la personne qui utilise cette installation connecte son compte Google, et seulement pour les outils
qu’elle active :</p>
<ul>
<li><strong>Google Drive</strong> : lire ses fichiers et en créer de nouveaux. Hive ne modifie que les fichiers qu’il a
lui-même créés.</li>
<li><strong>Gmail</strong> : envoyer des mails en son nom, à sa demande ou à celle d’un de ses agents, avec son accord par
défaut. Hive ne peut ni lire, ni modifier, ni supprimer ses mails.</li>
<li><strong>L’adresse e-mail du compte</strong>, pour savoir quel compte est connecté.</li>
</ul>

<h2>Où vont les données</h2>
<ul>
<li>Les jetons d’accès Google sont chiffrés dans le coffre de cette installation, sur son serveur.</li>
<li>Le contenu qu’un agent lit (un document Drive) ou rédige (un mail) est transmis à l’API Claude d’Anthropic,
uniquement pour accomplir la tâche demandée, selon les conditions de cette API.</li>
<li>Aucune donnée n’est vendue, ni utilisée pour de la publicité, ni pour entraîner un modèle d’IA par Hive.</li>
<li>L’utilisation et le transfert à toute autre application des informations reçues des API Google respectent les
<a href="https://developers.google.com/terms/api-services-user-data-policy">Règles concernant les données utilisateur
des services d’API Google</a>, y compris les exigences d’utilisation limitée.</li>
</ul>

<h2>Conservation et suppression</h2>
<ul>
<li>Déconnecter Google Drive ou supprimer un compte mail dans Hive efface ses jetons de cette installation.</li>
<li>L’accès peut être retiré à tout moment depuis le compte Google :
<a href="https://myaccount.google.com/permissions">myaccount.google.com/permissions</a>.</li>
<li>Les fichiers de travail d’une exécution sont effacés à sa fin ; ce qui doit rester est déposé là où l’utilisateur
l’a demandé.</li>
</ul>

<h2>Contact</h2>
<p>La personne qui héberge cette installation de Hive, à l’adresse indiquée sur l’écran d’autorisation de Google.</p>
</main>
</body>
</html>
`;
}
