# Les outils

[← Le README](../README.md) · [Agents](agents.md) · [Scénarios](scenarios.md) · [Chat](chat.md) · [Carnet](carnet.md) · [Outils](outils.md) · [Développement](developpement.md) · [Exploitation](exploitation.md)

Ce que tes agents peuvent faire au-delà de parler : paquets intégrés, serveurs MCP, mails, fichiers, Google Drive.

<p align="center">
  <img src="outils.jpg" alt="La page Outils : la sélection vérifiée, puis tout le registre officiel MCP." width="900">
</p>

## Les sources d'outils

En plus des outils déclarés dans son harnais, un agent reçoit ceux que tu actives pour lui dans l'interface
(onglet Outils de l'agent), avec un niveau d'accès par outil. Ils y sont rangés par source : chaque source se déplie,
dit combien de ses outils sont activés, et permet de tous les activer et de régler leur niveau d'un coup. Ils
viennent de deux sortes de sources.

**Les paquets intégrés** (`src/tools/packs.ts`) sont du code du dépôt : aujourd'hui `carnet`, `web`, `notifications`,
`mail`, `fichiers-travail`, `serveurs` et `google-drive`.

**Les serveurs MCP** (Model Context Protocol) s'installent depuis la page Outils. Hive est le client MCP : leurs
appels passent par `ctx.runTools`, donc par le journal, la simulation et la validation. Un outil MCP activé
s'exécute : en `lecture` si le serveur le dit en lecture seule (il tourne alors aussi en simulation), en `ecriture`
sinon. Ces annotations sont déclarées par le serveur lui-même.
Deux types de serveurs : distant (une adresse, avec un jeton ou une connexion OAuth si besoin) ou programme lancé par
Hive (`npx -y paquet@version`).

**Connexion OAuth** : pour un service distant qui demande ton autorisation plutôt qu'un jeton fixe (Runalyze, et
beaucoup de serveurs du registre). Sur la carte du serveur, dans la page Outils :

1. saisis l'identifiant et le secret de l'application que te donne le service (Runalyze : menu MCP de tes réglages).
   S'il demande une adresse de retour, donne-lui `HIVE_URL` + `/api/oauth/mcp/callback`. Sans identifiant, Hive tente
   de s'inscrire tout seul, si le service le permet ;
2. « Connecter avec OAuth » ouvre la page d'accord du service, qui revient ensuite sur Hive.

Le SDK MCP fait le protocole (découverte, PKCE, échange du code, renouvellement) ; `src/core/mcp-oauth.ts` lui dit
où ranger les choses : l'application et les jetons dans le coffre (`mcp.<id>.oauth.*`, effacés avec le serveur), le
vérificateur en mémoire, à usage unique, 10 minutes au plus. Les jetons se renouvellent seuls ; une connexion qui
aurait besoin de ton accord (pour un agent planifié, par exemple) échoue avec un message au lieu de rediriger.

### Le catalogue

- **Une sélection vérifiée** : Actual Budget, GitHub (serveur officiel), Fichiers (un dossier de travail pour tes
  agents) et un serveur de démonstration pour tester l'installation.
- **Tout le registre officiel MCP**, environ 80 000 serveurs, à chercher, filtrer et trier. Hive en garde une copie
  locale, mise à jour chaque nuit, pour que tout réponde instantanément.
- **Un ajout à la main**, pour n'importe quel serveur.

> [!WARNING]
> Le registre est un annuaire ouvert : n'importe qui peut y publier, y compris de faux serveurs qui font passer tes
> jetons par un intermédiaire. Pour t'aider à trier :
>
> - **l'éditeur est affiché tel que le registre l'a vérifié** : `notion.com` (prouvé par le domaine) ou
>   `github.com/firebase` (prouvé par le compte GitHub) ;
> - **la popularité est prise à la source**, puisque le registre n'en donne aucune : téléchargements npm de la
>   semaine, et étoiles GitHub du dépôt si tu ranges un jeton GitHub dans le coffre sous le nom `github.token` (un
>   jeton « fine-grained » sans aucun droit suffit). Elle mesure le paquet ou le dépôt, pas forcément le serveur MCP ;
> - **un badge signale les entrées qui installent exactement le même paquet** qu'un autre éditeur.

## Le web

Le paquet **Web** donne à un agent `web_search` (chercher) et `web_fetch` (lire une page ou un PDF). Ce sont des
outils exécutés par l'API Claude elle-même : Hive ne fait que les déclarer (`defineServerTool`), n'appelle aucun site
et n'a rien à ouvrir dans sa NetworkPolicy. Le résultat arrive dans la réponse de Claude, avec des citations : le
chat ajoute les sources à la fin de la réponse.

- **Coût** : 1 centime par recherche, plus les tokens lus (compté dans le coût de l'exécution). Au plus 5
  recherches et 10 pages par requête, 20 000 tokens par page.
- **Selon le modèle** : Opus, Sonnet et Fable utilisent les versions à filtrage dynamique (Claude trie les
  résultats avant de les lire) ; Haiku, les versions de base.
- **Prudence** : `web_fetch` ne lit que des adresses déjà présentes dans la conversation, et une page peut contenir
  des consignes piégées : sur un agent qui lit le web, mets « avec ton accord » les outils qui modifient ou envoient
  quelque chose.

Hive (le chat) a le web d'office ; pour un autre agent, active le paquet dans son onglet Outils.

## Les mails

**Envoyer des mails** (paquet Mail, outil `mail_envoyer`) : tes comptes d'envoi se règlent dans Outils → Mail,
plusieurs adresses possibles, avec « Envoyer un test ». Un **compte Google** s'ajoute en un clic : tu choisis ton
adresse et tu acceptes chez Google, sans mot de passe. L'autorisation est limitée à l'envoi (`gmail.send` : Hive ne
peut ni lire ni supprimer tes mails), révocable depuis ton compte Google, et l'envoi passe par l'API Gmail en HTTPS,
sans les ports SMTP. Il faut une fois un identifiant OAuth Google, le même que pour Drive, mais Drive n'est pas
nécessaire : Outils → Mail guide sa création (activer l'API Gmail ; voir aussi [« Google Drive »](#google-drive)). Un
**compte SMTP** se règle avec son serveur et son mot de passe, rangé dans le coffre (pour Gmail en SMTP, un mot de
passe d'application). L'agent **Courrier**, livré avec Hive, a son formulaire dans l'onglet Lancer : la boîte
d'envoi, les destinataires, l'objet, une consigne (il rédige) ou ton texte exact, les fichiers à joindre et
« Valider avant envoi ». Ce que tu fixes dans le formulaire, l'agent ne peut pas le changer : l'outil refuse un autre
compte, d'autres destinataires (ni plus, ni moins, ni copie cachée), un autre objet et, en texte exact, un autre
texte ; une exécution de Courrier se refait par le formulaire (« Nouveau mail »). L'outil s'active aussi sur
n'importe quel autre agent. Pièces jointes : un fichier par son nom (un fichier de l'exécution, voir plus bas, ou un
chemin du dossier partagé), ou un fichier que l'agent écrit sur le moment (`rapport.csv`…), 10 Mo au plus par mail.
L'outil demande ton accord par défaut (tu vois destinataires, objet, texte et pièces jointes dans « À valider ») ;
le réglage de l'agent peut passer en envoi direct, et il se change pour un lancement (le formulaire de Courrier) ou
pour une étape de scénario (« Ses mails, à cette étape »), jamais par l'agent ; jamais en « lecture » : rien ne part
en simulation. Au plus N mails par 24 heures et par compte (20 par défaut), et la liste des derniers envois
(`src/core/mail.ts`, `src/tools/mail.ts`). Dans un scénario, l'option d'étape « attendre mes décisions » fait
attendre le scénario tant que ses actions « avec ton accord » ne sont pas décidées (12 heures au plus) ; la suite
reçoit tes décisions, et une action acceptée qui échoue fait échouer l'étape.
**Réseau** : un compte Google passe par HTTPS (443), comme Drive. Un compte SMTP passe par le port 465 (SSL/TLS)
ou 587 (STARTTLS). En local, rien à faire. Derrière un
pare-feu, ces ports doivent pouvoir sortir : sur Kubernetes, la NetworkPolicy de `deploy/base/hive.yaml` les ouvre
déjà (voir [deploy/README.md](../deploy/README.md), « Envoyer des mails ») ; ailleurs, ouvre-les en sortie vers ton serveur SMTP. Certains
hébergeurs bloquent l'envoi de mails sortants : « Envoyer un test » le dit tout de suite (« Impossible de joindre… »).

## Les fichiers

**Les fichiers** : un agent écrit un fichier (`fichier_ecrire`) ou un PDF (`pdf_creer`, à partir de Markdown : une
lettre, un compte rendu), lit ceux qu'il a reçus (`fichiers_disponibles`, `fichier_lire` : texte, PDF et images,
que Claude lit lui-même) et peut en déposer une copie dans le dossier partagé quand tu le lui demandes
(`fichier_deposer`). Paquet « Fichiers de travail », dans Outils (`src/tools/fichiers-travail.ts`). Les fichiers
d'une exécution sont **éphémères et cloisonnés** : une exécution voit les siens, ceux déposés à son lancement et,
dans un scénario, ceux du tour en cours des étapes reliées en amont par des liens pris (Lettre → Demander →
Courrier) ; rien d'autre. Ils sont effacés à la fin de l'exécution ou du scénario, sauf tant qu'une demande
d'accord en attente peut encore en avoir besoin (un mail accepté plus tard garde sa pièce jointe). Un scénario en
échec, arrêté ou coupé les garde 24 heures, le temps de le reprendre sans refaire l'étape qui les a produits ; une
tâche horaire les efface ensuite (passé ce délai, la reprise est refusée si une étape gardée devait en donner). Ce
qui doit rester est déposé ailleurs par le scénario : un mail, Drive, le dossier partagé
(`src/core/run-files.ts`). Les fichiers d'une exécution sont listés sur sa page, téléchargeables tant qu'ils
existent.
Le **dossier partagé** (`data/fichiers`, Carnet → Fichiers) est celui du serveur MCP Fichiers : tout agent qui en a
les outils le voit. On y dépose, télécharge et supprime depuis l'interface ; un agent n'y écrase jamais un fichier, et
aucun chemin n'en sort (ni `..`, ni lien symbolique vers l'extérieur ; `src/core/shared-files.ts`).
Le PDF est fait en JavaScript (pdfkit, polices standard) : rien à installer sur le serveur, il arrive avec
`npm ci`. Ces polices couvrent le français ; les rares signes absents (→, emoji) sont remplacés (`src/core/pdf.ts`).

## Google Drive

Hive parle directement à l'API Google, avec ton propre identifiant OAuth : tes fichiers ne passent par aucun
service tiers.

1. Dans la console Google Cloud, active l'API Google Drive pour un projet (et l'API Google Sheets pour les tableurs,
   l'API Gmail pour envoyer des mails depuis un compte Google).
2. Configure l'écran de consentement OAuth (type « Externe ») et ajoute ton adresse comme utilisateur test.
3. Crée un ID client OAuth de type « Application Web », avec l'URI de redirection affichée dans Hive
   (`HIVE_URL` + `/api/oauth/google/callback`).
4. Colle l'ID et le secret dans Outils → Google Drive, puis clique sur « Connecter Google Drive ».
5. Passe l'application en « production ». En « test », Google coupe l'accès tous les 7 jours (Drive comme les comptes
   mail : il faudrait reconnecter). Google demande d'abord de compléter Branding : page d'accueil `HIVE_URL/`, règles
   de confidentialité `HIVE_URL/confidentialite` (une page publique de Hive, sans connexion : ce que Hive fait des
   données Google), domaine autorisé celui de `HIVE_URL`. Puis Audience → « Publier l'application ». Pour un usage
   personnel, l'écran « Google n'a pas validé cette application » est normal : « Paramètres avancés », puis continuer.

Le même client sert aux **comptes mail Google** (Outils → Mail, « Ajouter un compte Google ») : chaque adresse a sa
propre autorisation, limitée à l'envoi, distincte de celle de Drive (déconnecter l'un ne déconnecte pas l'autre). Pour
le mail seul, sans Drive : active seulement l'API Gmail, et enregistre l'identifiant depuis Outils → Mail. Une
adresse qui sert à la fois à Drive et à l'envoi n'est jamais révoquée par Hive quand on retire l'un des deux : Google
pourrait retirer les deux à la fois ; l'accès se retire alors depuis ton compte Google.

Droits demandés : lire tout ton Drive, et créer des fichiers (Hive ne peut modifier que ceux qu'il a créés).
Outils : `drive_chercher`, `drive_lister`, `drive_lire` (Docs, Sheets, fichiers texte, Word `.docx` en texte, PDF), `drive_creer_document` et
`drive_tableur_ajouter`.

- **Les tableurs** : `drive_tableur_ajouter` complète un Google Sheets retrouvé par son titre dans le dossier, créé au
  premier appel avec ses colonnes (en gras et figées). Les valeurs sont écrites telles quelles (`RAW`) : un texte venu
  du web qui commence par « = » reste du texte, jamais une formule. Il faut l'API Google Sheets activée dans le projet.
  L'agent Offres y range chaque semaine les offres retenues (tableur « Offres d'emploi »).

- **Les PDF** (5 Mo au plus) sont envoyés tels quels à Claude, qui en lit le texte et les images des pages. Dans le
  chat, un PDF reste dans la conversation et repart à chaque message (relu depuis le cache si tu réponds en moins de
  5 minutes). Le journal n'en garde que la taille, pas le contenu.
- **Limiter à un dossier** : dans Outils → Google Drive, colle le lien d'un dossier. Les outils ne voient plus que ce
  dossier et ses sous-dossiers : `drive_lister` part de lui, `drive_chercher` ne cherche que dedans, `drive_lire`
  refuse un fichier qui n'y est pas (en remontant ses dossiers parents), et `drive_creer_document` y crée ses
  documents. C'est Hive qui applique la limite, quoi que demande l'agent : l'autorisation Google, elle, couvre
  toujours tout le Drive. Le dossier est rangé dans le coffre (`google.folder_id`) ; « Retirer la limite » rend tout
  le Drive.
