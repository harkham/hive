<p align="center">
  <img src="web/public/icons/icon-192.png" width="84" alt="">
</p>

<h1 align="center">Hive</h1>

<p align="center">
  <strong>Des agents Claude qui travaillent pour toi, sur ton serveur.</strong>
</p>

<p align="center">
  <a href="#fonctionnalités">Fonctionnalités</a> ·
  <a href="#installer">Installer</a> ·
  <a href="#configuration">Configuration</a> ·
  <a href="#pour-les-développeurs">Pour les développeurs</a> ·
  <a href="docs/fonctionnement.md">En détail</a>
</p>

<p align="center">
  <img src="docs/chat.jpg" alt="La page Chat : Hive a confié le bilan des dépenses à l'agent Dépenses, puis prépare un mail qui attend ton accord sous sa réponse." width="900">
</p>

Hive est une plateforme d'agents IA auto-hébergée, construite sur l'API Claude. Tu lui parles dans un chat, au clavier
ou à la voix. Il répond lui-même ou confie la tâche à tes agents. Chaque agent a un rôle, des outils, un horaire et une
mémoire. Tout ce qu'il fait est écrit dans un journal, et les actions que tu veux contrôler attendent ton accord.

Tout tourne chez toi, dans un seul processus Node avec une base SQLite, et tes secrets sont chiffrés. Il n'y a ni file
de messages ni serveur de base de données à administrer.

## Fonctionnalités

### Le chat

La page Chat parle à **Hive**, l'agent principal.

- **Il répond avec le carnet et le web**, sources citées. Pour le reste, il **confie la tâche à tes agents**, à
  plusieurs en même temps si besoin, puis fait la synthèse.
- **Tu le vois travailler** : ce qu'il fait (« Confie une tâche à Dépenses »), puis sa réponse pendant qu'elle s'écrit.
- **Les actions qui attendent ton accord** (un mail, par exemple) s'affichent sous sa réponse : tu acceptes ou refuses
  sans quitter la conversation.
- **Des fichiers joints** (images, PDF, textes) et **la dictée** au micro.
- **Une personnalité réglable**, à l'écrit et à l'oral.
- **« Discuter »** sur le résultat d'un agent ouvre une conversation qui l'a sous les yeux.

#### La conversation vocale

<p align="center">
  <img src="docs/vocal.jpg" alt="La conversation vocale sur un téléphone : Hive écoute la question et ses alvéoles s'allument en miel, il réfléchit en confiant la question à Dépenses, puis il répond à voix haute, en pervenche, avec sa réponse en sous-titre." width="840">
</p>

Le bouton à côté du micro ouvre un écran plein d'alvéoles :
- **Tu parles** : les alvéoles s'allument en miel à chaque mot, et ta phrase part toute seule à la pause.
- **Il réfléchit**, et confie la question à un agent s'il le faut.
- **Il répond à voix haute**, en pervenche, avec sa réponse en sous-titre, puis il t'écoute de nouveau. À l'oral, il
  répond court : une phrase si possible, la réponse d'abord.

Les voix françaises Chirp 3 HD de Google lisent ses réponses, ou à défaut la voix de l'appareil. Un toucher sur
l'alvéole le coupe. Pour finir, dis « terminé ». Le chat garde tout l'échange.

### Les agents

![La page Agents : chaque agent, son mode de lancement, sa dernière exécution, la prochaine et son modèle.](docs/agents.jpg)

Un agent, c'est un nom, une description, un rôle écrit en texte libre et un harnais (la boucle qui parle à Claude). Il
se crée depuis le site et sert tout de suite, sans redémarrage.

- **Quand il travaille** :
  - à la demande ;
  - selon un horaire ;
  - seulement quand il y a du nouveau : Hive vérifie lui-même, sans payer Claude ;
  - à l'appel d'un webhook ;
  - ou quand un autre agent lui confie une tâche.
- **Avec quel modèle** : Fable, Opus, Sonnet ou Haiku, et l'effort de réflexion voulu.
- **Ce qu'il peut dépenser** : un plafond en dollars par mois. La page « Dépenses Claude » montre ce que chacun a coûté.
- **Ce qu'il peut faire** : les outils que tu lui actives, voir [Les outils](#les-outils).
- **Trois agents sont livrés** :
  - **Hive**, l'agent du chat ;
  - **Carnet**, qui range ta mémoire ;
  - **Courrier**, qui rédige et envoie des mails à partir d'un formulaire.

### Chaque exécution, visible

![La page d'une exécution : sa durée, ses tokens, son coût, puis la réponse finale de l'agent Veille.](docs/execution.jpg)

Chaque exécution garde :
- la tâche, la réponse finale, la durée, les tokens et le coût ;
- un journal tour par tour, en deux modes : « Avancement » (ce que l'agent dit et décide) et « Tout le détail » (les
  requêtes exactes envoyées à Claude, ses réponses, chaque outil appelé).

Depuis sa page, tu peux :
- la relancer ;
- la rejouer en simulation, sans que rien soit écrit ni envoyé ;
- discuter du résultat avec Hive ;
- laisser un retour (« trop long »), que l'agent relira à chaque fois.

L'Historique garde toutes les exécutions.

### À valider

![La page À valider : un scénario attend ta réponse, et une suppression de note attend ton accord.](docs/validations.jpg)

Activer un outil pour un agent, c'est l'autoriser. Chaque outil a un niveau d'accès, que tu règles agent par agent :

- **lecture** : exécuté tout de suite, même en simulation ;
- **écriture** : exécuté tout de suite, sauf en simulation ;
- **avec ton accord** : l'action attend dans « À valider » avec ses paramètres exacts (pour un mail : destinataires,
  objet, texte et pièces jointes), et ne s'exécute que si tu acceptes. Une notification te prévient.

Un agent peut aussi te poser une question et attendre ta réponse. Quand tu refuses une action, tu peux dire pourquoi :
le motif rejoint le carnet, et l'agent le relira.

### Les scénarios

![L'exécution d'un scénario sur son schéma : Dépenses et Rapports ont terminé, l'étape Demander attend ta réponse, Courrier est à venir.](docs/scenario.jpg)

Un scénario est un programme que tu composes sur un schéma :
- **un but** ;
- **des étapes** : un agent avec sa consigne, ou une question pour toi ;
- **ce qui suit chaque étape** : en cas de réussite ou d'échec, selon un choix de l'agent, ou selon ta réponse.

Le schéma permet des branches en parallèle, des boucles avec un nombre de tours maximum, et des étapes qui tournent une
fois pour chaque élément d'une liste.

Un scénario se lance à la main, en simulation ou selon un horaire, avec un plafond en dollars par exécution. Quand il
se termine, il t'envoie son résultat. S'il échoue, tu le reprends à l'étape qui a échoué : les étapes réussies ne sont
ni refaites ni repayées.

### Le carnet

![Le carnet : les notes épinglées, lues en entier, et les autres, lues par leur titre, chacune avec les agents qui la lisent.](docs/carnet.jpg)

Le carnet est ta mémoire : des notes libres, lues par tous les agents ou seulement par ceux que tu choisis.
- **Les notes épinglées** sont relues en entier à chaque exécution, **les autres** seulement par leur titre : l'agent
  ouvre celles qui concernent sa tâche.
- **Les agents peuvent y ajouter** ce qu'ils apprennent.
- **Tes retours et tes refus** s'y rangent, dans une note par agent.
- **Un dossier partagé** (Carnet → Fichiers) garde les fichiers que tes agents peuvent lire.

### Les outils

![L'onglet Outils d'un agent : les outils de son harnais et ceux ajoutés depuis l'interface, chacun avec son niveau d'accès.](docs/outils.jpg)

- **Les paquets intégrés** :
  - le carnet ;
  - le web : chercher et lire des pages, par l'API Claude ;
  - les notifications et les questions ;
  - le mail, depuis tes comptes Google ou SMTP ;
  - les fichiers de travail : lire, écrire, créer un PDF ;
  - Google Drive : chercher, lire, créer des documents, remplir un tableur ;
  - les serveurs SSH : des commandes sur tes machines, avec ton accord ou en automatique.
- **Les serveurs MCP** :
  - une sélection vérifiée ;
  - tout le registre officiel MCP, environ 80 000 serveurs, à chercher et à trier par popularité ;
  - un serveur ajouté à la main, avec une connexion OAuth si le service la demande.
- **Un niveau d'accès par outil** : lecture, écriture ou avec ton accord, réglé dans l'onglet Outils de l'agent.

### Sur ton téléphone

<p align="center">
  <img src="docs/telephone.jpg" alt="Hive sur un téléphone : l'accueil du chat en thème sombre, la page À valider en thème clair, et le carnet avec la palette Catppuccin." width="840">
</p>

Hive s'installe comme une app (PWA) et s'ouvre directement sur le chat.
- **Les notifications** se choisissent sujet par sujet :
  - les actions à valider ;
  - les réponses de Hive ;
  - les erreurs des agents lancés tout seuls ;
  - les messages que les agents t'envoient ;
  - la fin des scénarios.
- **Chaque page marche sur téléphone**.
- **L'apparence** : un thème clair ou sombre, et plusieurs palettes de couleurs.

### Sécurité et données

- **Ton propre mot de passe**, choisi avec un code qui n'apparaît que dans les journaux du serveur.
- **Un coffre** : les clés et jetons sont chiffrés dans la base. Ils ne sont jamais renvoyés à l'interface ni montrés
  à Claude.
- **Une sauvegarde chiffrée** chaque nuit dans ton Google Drive.

## Installer

**Ce qu'il faut** :
- Node 24 et git ;
- une clé API Claude, à créer dans la [console Claude](https://platform.claude.com).

### 1. Lancer Hive sur ta machine

```bash
git clone https://github.com/harkham/hive.git
cd hive
npm ci
npm run dev
```

L'interface s'ouvre sur http://localhost:5173, et l'API tourne sur le port 3000. Les données vont dans `data/`.

### La connexion

La première fois, Hive te fait choisir un mot de passe de 12 caractères au moins. Il te demande pour cela le **code de
première connexion**, écrit dans le terminal :

```
[connexion] Aucun mot de passe. Code de première connexion : ABCD-EFGH-JKLM (il change à chaque redémarrage).
```

Seule une personne qui a la main sur le serveur peut donc choisir ce mot de passe.
- Une session dure 30 jours.
- Réglages → Connexion sert à changer le mot de passe ou à déconnecter les autres appareils.
- **Mot de passe oublié** : lance `npm run mot-de-passe-oublie` là où sont les données. Sur Kubernetes, c'est
  `kubectl -n <espace> exec deploy/hive -- node src/mot-de-passe-oublie.ts`. Un nouveau code apparaît ensuite dans les journaux.

### 2. Les premiers réglages

1. **La clé API** : colle-la dans Réglages → Clé API Claude. Elle est vérifiée par un appel gratuit, puis chiffrée dans
   le coffre. Tu peux aussi la mettre dans `.env` (`ANTHROPIC_API_KEY`, voir `.env.example`), mais celle des Réglages
   passe avant.
2. **Parle à Hive** dans la page Chat.
3. **Crée un agent** depuis Agents → Nouvel agent, avec :
   - un nom ;
   - une description, qui permet à Hive de savoir quand lui confier une tâche ;
   - un harnais (Modèle, pour commencer) ;
   - un rôle.

   Ensuite, sur sa page, règle ses outils (onglet Outils), son horaire et son modèle (onglet Réglages).
4. **Écris dans le carnet** ce que tes agents doivent savoir : tes préférences, tes règles, les infos pratiques.

### 3. Brancher tes services

Tout est facultatif : chaque service s'ajoute quand tu en as besoin.

#### Google Drive

Hive parle directement à l'API Google avec ton propre identifiant OAuth : tes fichiers ne passent par aucun service
tiers.

1. Dans la console Google Cloud, active l'API Google Drive pour un projet. Active aussi l'API Google Sheets pour les
   tableurs, et l'API Gmail pour envoyer des mails depuis un compte Google.
2. Configure l'écran de consentement OAuth (type « Externe ») et ajoute ton adresse comme utilisateur test.
3. Crée un ID client OAuth de type « Application Web », avec l'URI de redirection affichée dans Hive (`HIVE_URL` +
   `/api/oauth/google/callback`).
4. Colle l'ID et le secret dans Outils → Google Drive, puis clique sur « Connecter Google Drive ».
5. Passe l'application en « production » : en « test », Google coupe l'accès tous les 7 jours. Google demande d'abord
   de compléter l'onglet Branding :
   - page d'accueil : `HIVE_URL/` ;
   - règles de confidentialité : `HIVE_URL/confidentialite`, une page publique de Hive qui dit ce qu'il fait des
     données Google ;
   - domaine autorisé : celui de `HIVE_URL`.

   Ensuite, Audience → « Publier l'application ». Pour un usage personnel, l'écran « Google n'a pas validé cette
   application » est normal : clique sur « Paramètres avancés », puis continue.

Pour limiter les agents à un dossier, colle le lien de ce dossier dans Outils → Google Drive.

#### Le mail

Les comptes d'envoi se règlent dans Outils → Mail.
- **Un compte Google** s'ajoute en un clic, avec l'identifiant OAuth créé ci-dessus et l'API Gmail activée. Il n'y a
  pas de mot de passe, et l'autorisation est limitée à l'envoi : Hive ne peut ni lire ni supprimer tes mails.
- **Un compte SMTP** se règle avec son serveur (port 465 ou 587), son utilisateur et son mot de passe, rangé dans le
  coffre. Pour Gmail en SMTP, il faut un mot de passe d'application.

« Envoyer un test » vérifie tout de suite que le compte marche. Par défaut, chaque mail attend ton accord dans « À
valider ».

#### La voix

Hive lit ses réponses avec les voix françaises **Chirp 3 HD** de Google :
1. dans la console Google Cloud, active l'API Cloud Text-to-Speech. La facturation doit être activée, mais le premier
   million de caractères par mois est gratuit ;
2. crée une clé d'API limitée à cette API ;
3. colle-la dans Réglages → Voix.

Sans clé, c'est une voix française de l'appareil qui lit.

#### Les notifications sur ton téléphone

Les notifications exigent que Hive soit en HTTPS, donc installé sur un serveur (voir l'étape 4). Sur Android, ouvre Hive
dans Chrome et choisis « Installer » (ou menu ⋮, « Ajouter à l'écran d'accueil »). Ensuite, dans Réglages → Notifications,
touche « Activer sur cet appareil » et coche les sujets voulus.

#### Tes serveurs SSH

Dans Outils → Serveurs, ajoute un serveur : Hive crée sa clé, que tu installes chez un utilisateur dédié du serveur
(jamais ton compte personnel). Tu choisis son accès (limité, ou complet avec sudo sans mot de passe) et si chaque
commande attend ton accord. Les agents qui ont le paquet Serveurs y exécutent ensuite des commandes.

### 4. Sur un serveur

Pour que les horaires, les notifications et les webhooks marchent, Hive doit tourner en continu, sur un serveur.

**Avec Kubernetes (k3s)** : c'est l'installation outillée. Le détail est dans [deploy/README.md](deploy/README.md).

1. **Prépare le serveur** une fois pour toutes : k3s, Docker, un registre local, cert-manager, ton domaine et les
   ports 80 et 443.
2. **Une seule fois**, crée :
   - l'espace de noms ;
   - ta configuration, à partir de `deploy/exemple/` (domaine, authentification éventuelle) ;
   - le Secret qui contient la clé du coffre.
3. **Lance `deploy/deploy.sh`** depuis ta machine. Il construit l'image sur le serveur, puis déploie Hive. Donne-lui
   ton serveur et ta configuration par `HIVE_SSH_HOST`, `HIVE_OVERLAY` et `HIVE_NAMESPACE` (voir l'en-tête du script).
4. **Choisis le mot de passe** avec le code écrit dans les journaux du pod.
5. **Refais les réglages** : le coffre du serveur n'est pas celui de ta machine.

Pour chaque nouvelle version, relance `deploy/deploy.sh`.

**Sans Kubernetes** :

```bash
git clone https://github.com/harkham/hive.git && cd hive
npm ci
npm run build
HIVE_URL=https://hive.example.org npm start
```

`npm start` sert l'API et l'interface construite sur `127.0.0.1:3000` (voir `PORT` et `HOST`). Deux choses restent à
ta charge, car Hive ne les fournit pas :
- **un relais HTTPS** pour ton domaine, placé devant Hive : la connexion Google, les notifications du téléphone et le
  cookie sécurisé en ont besoin ;
- **un service** qui garde le processus lancé.

> [!IMPORTANT]
> Sauvegarde la clé du coffre (`HIVE_VAULT_KEY`, ou le fichier `data/vault.key`) ailleurs que sur le serveur : sans
> elle, les secrets et les sauvegardes sont perdus. Sur Kubernetes, elle est dans le Secret `hive-env`
> (`kubectl -n <espace> get secret hive-env -o jsonpath='{.data.HIVE_VAULT_KEY}' | base64 -d`).

### La sauvegarde

Dans Réglages, ligne « Sauvegarde », colle le lien d'un dossier de ton Google Drive (Hive doit être connecté à Drive).
Chaque nuit à 3 h, et quand tu cliques sur « Sauvegarder maintenant », Hive y envoie
`hive-sauvegarde-AAAA-MM-JJ_HHhMM.enc` (`src/core/backup.ts`).

- **Ce qui est gardé** :
  - une copie cohérente de la base, prise sans arrêter Hive : réglages, carnet, conversations, historique et coffre ;
  - les agents (`data/agents/`) ;
  - le dossier partagé (`data/fichiers/`).

  Les caches ne partent pas.
- **Le chiffrement** : AES-256-GCM, avec une clé tirée de la clé du coffre, si bien que Google ne peut pas lire la
  sauvegarde.
- **La rotation** : Hive garde les 7 dernières sauvegardes, puis la plus récente de chaque semaine pendant 4 semaines.
  Un échec t'envoie une notification.

Pour restaurer :

1. Télécharge la sauvegarde depuis Drive, puis lance
   `HIVE_VAULT_KEY=… node scripts/dechiffrer-sauvegarde.ts hive-sauvegarde-….enc`. Remplace les points par la clé, ou
   écris `HIVE_VAULT_KEY=$(cat data/vault.key)`. Lance ensuite `tar -xzf hive-sauvegarde-….tar.gz` : tu obtiens
   `hive.db`, `agents/` et `fichiers/`.
2. Arrête Hive et remplace, dans son dossier de données :
   - `hive.db`, en supprimant aussi `hive.db-wal` et `hive.db-shm` ;
   - `agents/` ;
   - `fichiers/`.

   Relance-le ensuite avec la même clé du coffre. Sur Kubernetes :
   - lance `kubectl -n <espace> scale deploy/hive --replicas=0` ;
   - remplace les fichiers dans le volume `hive-data`, par exemple avec un pod temporaire qui le monte, et `kubectl cp` ;
   - relance avec `--replicas=1`. Le Secret `hive-env` doit garder la même `HIVE_VAULT_KEY`.

### Mettre à jour

- **En local** : `git pull && npm ci`, puis relance `npm run dev`.
- **Sur Kubernetes** : relance `deploy/deploy.sh`.
- **Sans Kubernetes** : `git pull && npm ci && npm run build`, puis redémarre `npm start`.

La base se met à jour toute seule au démarrage.

## Configuration

Les réglages se saisissent dans l'interface. Quelques variables d'environnement complètent, dans `.env` (voir
`.env.example`) ou dans l'environnement du processus :

| Variable | Rôle | Par défaut |
|---|---|---|
| `ANTHROPIC_API_KEY` | clé de l'API Claude, si elle n'est pas saisie dans Réglages | (aucune) |
| `HIVE_VAULT_KEY` | clé du coffre, 32 octets en base64 (`openssl rand -base64 32`) | `data/vault.key` |
| `HIVE_URL` | adresse publique de l'interface : redirections OAuth, cookie `Secure` en https, seule origine acceptée pour les modifications | `http://localhost:5173` |
| `PORT`, `HOST` | écoute de l'API | `3000`, `127.0.0.1` |
| `DATA_DIR` | dossier des données | `./data` |
| `FUSEAU` | fuseau horaire de la planification | `Europe/Paris` |
| `HIVE_PUSH_CONTACT` | contact (`mailto:` ou `https:`) transmis au service qui achemine les notifications du téléphone | une adresse neutre, qui ne dit rien de toi |
| `HIVE_EDITION_CODE` | `1` : le code des harnais se modifie depuis l'interface (onglet Harnais). `npm run dev` le met ; en production, le code vient du dépôt | (désactivé) |

Ce que contient `data/` :
- `hive.db`, `agents/` et `fichiers/` : tes données, tes agents et le dossier partagé, emportés par la sauvegarde ;
- `vault.key` : à garder ailleurs si la clé n'est pas dans `HIVE_VAULT_KEY` (la sauvegarde ne l'emporte pas) ;
- `registre-mcp.db` : le cache du registre MCP, reconstruit chaque nuit.

## Commandes

| Commande | Rôle |
|---|---|
| `npm run dev` | API (redémarre quand le code change) et interface |
| `npm run build` | construire l'interface (`web/dist`), servie par l'API en production |
| `npm start` | lancer le serveur de production |
| `npm run agent -- <id> [--simulation] [--detail] "tâche"` | lancer un agent dans le terminal |
| `npm run agent:debug -- <id> "tâche"` | la même chose, en attendant le débogueur |
| `npm run nouveau-harnais -- <id> "Nom"` | créer un harnais sur mesure à partir du modèle |
| `npm run apercu` | l'interface sur des données jetables, mot de passe déjà posé (voir CLAUDE.md) |
| `npm run captures` | refaire les captures de ce README (`docs/*.jpg`) sur des données inventées, avec Chrome sans écran |
| `npm test` | les tests, avec un faux Claude : rien n'est facturé |
| `npm run typecheck` | vérifier les types (serveur et interface) |
| `npm run mot-de-passe-oublie` | effacer le mot de passe de Hive et fermer les sessions |

## Pour les développeurs

Dans Hive, un harnais, c'est du code, et un agent, ce sont des données :
- **un harnais** est la boucle qui parle à Claude, dans un fichier TypeScript du dépôt (`harnais/<id>/harnais.ts`). Tu
  le lis, le modifies et le suis pas à pas au débogueur. Deux sont livrés :
  - le modèle, la boucle standard ;
  - le chat.
- **un agent** est un dossier de données (`data/agents/<id>/`) : son nom, sa description, le harnais choisi et son rôle.

`npm run nouveau-harnais` copie le modèle pour une boucle sur mesure. Les tests tournent avec un faux Claude, et
`npm run apercu` montre l'interface sur des données jetables.

Le détail de chaque fonction est dans [docs/fonctionnement.md](docs/fonctionnement.md) : ce que la plateforme fournit
au harnais (`ctx`), les niveaux d'accès, les scénarios, le débogage. Ce qui reste à faire ou à vérifier
est dans [TODO.md](TODO.md).

### Organisation du code

```
harnais/
  modele/             la boucle standard (et le rôle proposé à un nouvel agent)
  chat/               la boucle du chat principal
agents/               les agents livrés (Hive, Carnet, Courrier), copiés dans data/agents au premier démarrage
src/
  sdk.ts              ce qu'un harnais importe : defineHarness, defineTool, defineServerTool, textOf, z
  tools/              les paquets d'outils intégrés (carnet, web, notifier, mail, fichiers-travail, serveurs,
                      google-drive) et leur liste (packs.ts), et les autres agents comme outils (agents.ts)
  core/
    runner.ts         lance une exécution et prépare le contexte ctx
    tools.ts          niveaux d'accès, simulation, mise en attente
    journal.ts        le journal des exécutions
    runs.ts, cost.ts  les exécutions, et l'estimation de leur coût
    registry.ts       les harnais et les agents : chargement, création, modification, suppression
    toolsources.ts    les outils effectifs d'un agent
    notes.ts, state.ts, approvals.ts, questions.ts, settings.ts, scheduler.ts, watch.ts, budget.ts
    conversations.ts  les conversations du chat
    attachments.ts    les fichiers joints au chat, envoyés à l'API Files
    scenario-graph.ts la forme d'un scénario (étapes, liens) et les règles du graphe, en fonctions pures
    scenarios.ts      les scénarios, et le moteur qui lance leurs étapes
    mail.ts           l'envoi de mails : comptes SMTP ou Google (API Gmail), pièces jointes, limite par jour
    run-files.ts      les fichiers d'une exécution : cloisonnés, passés d'une étape à l'autre, effacés à la fin
    shared-files.ts   le dossier partagé (data/fichiers), aux chemins confinés
    pdf.ts            un PDF à partir de Markdown
    docx.ts           le texte d'un fichier Word, lu avec zlib
    serveurs.ts       les serveurs SSH : clés, clé du serveur retenue, exécution d'une commande
    push.ts, notifications.ts  l'envoi des notifications et quand les envoyer
    vault.ts          le coffre
    anthropic.ts      la clé de l'API Claude : celle du coffre, ou ANTHROPIC_API_KEY
    auth.ts           la connexion : mot de passe, sessions, essais limités
    hooks.ts          la clé de webhook d'un agent (les routes dans src/api-hooks.ts)
    backup.ts         la sauvegarde chiffrée dans Google Drive
    mcp.ts, mcp-oauth.ts  le client MCP et ses connexions OAuth
    catalog.ts        la sélection vérifiée
    mcp-registry.ts   l'index local du registre et la popularité
    db.ts             la base SQLite et ses migrations
  app.ts              le serveur web (la connexion devant tout, src/api-auth.ts), écouté par server.ts
  api.ts, api-*.ts    les routes de l'API (chat, outils, scénarios, mail, fichiers, voix, serveurs…)
  privacy.ts          la page publique des règles de confidentialité (/confidentialite)
  config.ts           les réglages lus dans l'environnement
  server.ts, cli.ts
web/                  l'interface (React, Vite) ; public/ : manifeste, service worker et icônes de l'app
test/                 les tests (faux Claude, vrai serveur MCP local, Google et registre simulés)
deploy/               le déploiement sur Kubernetes (k3s)
docs/                 le détail des fonctions (fonctionnement.md) et les captures de ce README (npm run captures)
```

Sous le capot : Node 24 (TypeScript exécuté directement), Fastify, SQLite intégré à Node (`node:sqlite`), le SDK
Anthropic, le SDK MCP, Zod, croner, et React avec Vite pour l'interface.

---

Identité visuelle inspirée de [Sillage](https://marlburrow.github.io/sillage/). Les captures montrent des données
inventées.
