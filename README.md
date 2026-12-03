<p align="center">
  <img src="web/public/icons/icon-192.png" width="84" alt="">
</p>

<h1 align="center">Hive</h1>

<p align="center">
  <strong>Des agents IA qui tournent sur ton serveur, et dont tu peux lire chaque ligne.</strong>
</p>

<p align="center">
  <a href="#démarrer">Démarrer</a> ·
  <a href="#comment-ça-marche">Comment ça marche</a> ·
  <a href="#le-carnet">Le carnet</a> ·
  <a href="#le-chat">Le chat</a> ·
  <a href="#les-outils-supplémentaires">Les outils</a> ·
  <a href="#déboguer-un-harnais">Déboguer</a> ·
  <a href="#commandes">Commandes</a>
</p>

<p align="center">
  <img src="docs/chat.jpg" alt="La page Chat : Hive répond avec le carnet et le web, et confie le budget à l'agent Dépenses." width="900">
</p>

Hive est une plateforme d'agents auto-hébergée construite sur l'API Claude. Chaque agent a un rôle, des outils, un
déclencheur et une mémoire. Surtout, son harnais (la boucle qui parle à Claude) n'est pas caché dans la plateforme :
c'est un fichier TypeScript du dépôt, que tu lis, modifies et suis pas à pas au débogueur.

C'est d'abord un projet d'apprentissage : comprendre ce qui se passe dans un agent en le construisant, du premier
appel à l'API jusqu'à la validation humaine des actions sensibles.

## En bref

- **Un harnais, c'est du code ; un agent, des données** : la boucle qui parle à Claude est un fichier du dépôt
  (`harnais/<id>/harnais.ts`), et chaque agent, créé depuis le site, choisit la sienne avec son nom et son rôle.
- **Tout est visible** : chaque exécution garde la requête exacte envoyée à Claude, sa réponse, les outils appelés,
  les tokens et le coût.
- **Autonome, et c'est toi qui choisis** : un outil que tu actives pour un agent s'exécute sans rien demander. Pour
  un outil précis, tu peux exiger ton accord : son action attend alors dans « À valider ».
- **Un chat principal** : tu parles à Hive, au clavier ou à la voix, qui répond avec le carnet et le web, et confie le
  reste au bon agent.
- **Sur ton téléphone** : Hive s'installe comme une app et te notifie quand une action attend ta décision.
- **Une mémoire que tu écris** : le carnet, des notes libres. Les agents relisent en entier celles que tu épingles,
  et ouvrent les autres quand elles concernent leur tâche.
- **Des outils à brancher** : paquets intégrés (web, Google Drive…) et serveurs MCP, avec tout le registre officiel à
  parcourir, trié par popularité.
- **Un coffre** : les secrets sont chiffrés, ni l'interface ni Claude ne voient jamais leur valeur.
- **Léger** : un seul processus Node, une base SQLite, pas de file de messages ni de base à administrer.

<table>
  <tr>
    <td width="50%"><img src="docs/agents.jpg" alt="La page Agents"></td>
    <td width="50%"><img src="docs/nouvel-agent.jpg" alt="Le formulaire Nouvel agent"></td>
  </tr>
  <tr>
    <td><b>Les agents</b> : ce qu'ils ont fait, ce qu'ils feront, avec quel modèle.</td>
    <td><b>Nouvel agent</b> : un nom, une description, un harnais et un rôle. Utilisable tout de suite.</td>
  </tr>
  <tr>
    <td><img src="docs/agent-outils.jpg" alt="L'onglet Outils d'un agent"></td>
    <td><img src="docs/carnet.jpg" alt="Le carnet"></td>
  </tr>
  <tr>
    <td><b>Ses outils</b> : par source, à activer d'un coup, avec un niveau d'accès pour chacun.</td>
    <td><b>Le carnet</b> : ta mémoire, lue par tous les agents ou seulement par ceux que tu choisis.</td>
  </tr>
</table>

## Démarrer

Il faut Node 24 et une clé API Claude.

```bash
git clone git@github.com:harkham/hive.git && cd hive
npm install
npm run dev
```

L'interface s'ouvre sur http://localhost:5173 (l'API tourne sur le port 3000). La première fois, elle demande de
choisir un mot de passe, avec le code de première connexion écrit dans le terminal (voir « La connexion »). Colle
ensuite ta clé API Claude dans
**Réglages** : elle est vérifiée par un appel gratuit, puis chiffrée dans le coffre. Tu peux aussi la mettre dans
`.env` (`ANTHROPIC_API_KEY`, voir `.env.example`) ; celle des Réglages passe avant.

Deux agents sont livrés : **Hive**, l'agent du chat, qui t'attend dans la page Chat, et **Carnet**, un agent de
démonstration qui range ta mémoire et répond à partir de ce que tu y as noté. Pour en ajouter : bouton
**Nouvel agent** sur la page Agents.

## Comment ça marche

```mermaid
flowchart LR
    D["<b>Déclencheur</b><br/>bouton · planning<br/>chat · terminal"] --> H["<b>Harnais</b><br/>harnais/…/harnais.ts<br/>prépare le prompt, envoie la requête,<br/>exécute les outils, recommence"]
    H -- "requête" --> C(("Claude"))
    C -- "réponse, ou<br/>appels d'outils" --> H
    H --> L["<b>lecture</b><br/>exécuté tout de suite"]
    H --> E["<b>écriture</b><br/>exécuté, sauf en simulation"]
    H --> V["<b>avec ton accord</b><br/>mis en attente dans « À valider »"]
```

Tout ce qui se passe est écrit dans le journal de l'exécution, tour par tour. Sa page le montre le plus récent en
haut, en deux modes : « Avancement » (ce que l'agent dit et décide ; chaque suite d'appels d'outils tient sur une ligne
qui les compte, à déplier) et « Tout le détail » (les requêtes envoyées à Claude, ses réponses, chaque outil).

### Un harnais, c'est du code ; un agent, des données

```mermaid
flowchart RL
    subgraph donnees["data/agents · données"]
        CA["<b>carnet/</b><br/>agent.json · instructions.md"]
        HI["<b>hive/</b><br/>agent.json · instructions.md"]
        NA["<b>les agents créés sur le site</b>"]
    end
    subgraph depot["dépôt · code versionné"]
        M["<b>harnais/modele/harnais.ts</b><br/>la boucle standard"]
        CH["<b>harnais/chat/harnais.ts</b><br/>la boucle du chat"]
    end
    CA --> M
    NA --> M
    HI --> CH
```

- **Un harnais** (`harnais/<id>/harnais.ts`) : la boucle `run(ctx)` et les outils de base. C'est ton code, dans le
  dépôt : tu le lis, le modifies (en local) et le suis au débogueur. Il est partagé par tous les agents qui l'ont
  choisi : le modifier change leur comportement à tous.
- **Un agent** (`data/agents/<id>/`) : `agent.json` (nom, description, harnais choisi) et `instructions.md` (son rôle,
  relu à chaque exécution). Il se crée depuis le site (**Nouvel agent**), est utilisable tout de suite, sans
  redémarrage ni déploiement, et son nom, sa description et son rôle se modifient sur sa page, aussi en production.
  Ses outils, son modèle et sa planification se règlent dans ses onglets.
- **Lancé à heure fixe, ou seulement s'il y a du nouveau** : avec l'option « Seulement s'il y a du nouveau »
  (onglet Réglages), Hive appelle lui-même, à chaque échéance de l'horaire, un outil en lecture de l'agent (ex.
  `runalyze__get_activities` avec `{"limit": 1}`), sans Claude, donc sans coût. Il garde l'empreinte du résultat et
  ne lance l'agent que si elle a changé, en lui donnant le nouveau résultat. Le premier résultat sert de référence ;
  une vérification en échec ne lance rien et s'affiche dans les réglages ; du nouveau pendant que l'agent travaille
  est repris à l'échéance suivante (`src/core/watch.ts`).
- **Un plafond de dépenses** (onglet Réglages de l'agent, en dollars par mois) : au-delà, l'agent ne travaille plus
  jusqu'au 1er du mois suivant. C'est vérifié avant chaque requête à Claude (une exécution en cours s'arrête aussi, au
  plus une requête de dépassement) et à chaque échéance (aucune exécution n'est alors créée), avec une notification par
  agent et par mois (`src/core/budget.ts`). Le montant du mois, en bas du menu, mène à « Dépenses Claude » : ce que
  chaque agent a coûté depuis le 1er, face à son plafond.
- **Les scénarios** (menu Scénarios) : un programme complet que tu composes. Un but (la consigne principale), des
  étapes, et ce qui suit chacune (`src/core/scenario-graph.ts`, `src/core/scenarios.ts`) :
  - **une étape** est un agent avec sa consigne (vide : sa tâche habituelle), ou une **question pour toi**
    (« Demander » : tu la reçois en notification et tu y réponds dans « À valider » ou sur la page de l'exécution,
    où tu vois le résultat de l'étape d'avant ; ta réponse choisit la suite, et l'étape suivante la reçoit comme une
    consigne de ta part) ;
  - **ensuite** : une étape réussie, échouée ou dans tous les cas mène à une ou plusieurs étapes, ou à la fin.
    Plusieurs suites partent **en même temps** ; une étape qui en suit plusieurs les attend toutes (une branche non
    prise ne la bloque pas). Le même agent dans deux branches en même temps : la seconde attend qu'il ait fini ;
  - **des sorties nommées** (« Des offres », « Rien de nouveau ») : l'agent choisit la sienne avec un outil qu'il ne
    reçoit qu'à ce moment-là ; sans choix, la suite par défaut, sinon c'est un échec ;
  - **un retour** (un lien vers une étape déjà passée) fait une boucle, avec un nombre de tours maximum : l'étape
    relancée reçoit le résultat de celle qui la renvoie. Tours épuisés, l'agent le sait ; s'il renvoie encore, le
    scénario s'arrête en échec (rien n'est fait à sa place, comme envoyer une lettre jugée mauvaise) ;
  - **pour chaque** : l'étape tourne une fois par élément de la liste que lui donne l'étape d'avant (outil de liste,
    20 éléments au plus), puis les réponses sont rassemblées pour la suite.

  Chaque étape reçoit le but, sa consigne et les résultats des étapes qui mènent à elle, présentés comme des données ;
  c'est une exécution normale de son agent (elle peut te poser une question ; ses actions « avec ton accord » arrivent
  dans « À valider » ; le scénario les attend seulement si l'étape a l'option « attendre mes décisions »). On le
  lance à la main, en simulation ou selon un horaire.
  Un échec sans suite prévue arrête le scénario (pas un arrêt : il ne suit jamais la suite « si échec »), qui dit
  pourquoi et te prévient s'il a été lancé par l'horaire. Un scénario terminé t'envoie son résultat final (sujet « Fin
  des scénarios » : « Scénario « Candidatures du jour » : terminé », suivi du début de ce qu'a rendu la dernière
  étape). Garde-fous : un plafond en dollars par exécution, vérifié
  avant chaque requête à Claude de chaque étape et des tâches qu'elles confient (aussi en simulation), et 30
  exécutions d'étapes au plus. Un scénario
  ne tourne pas deux fois à la fois, et il est figé au lancement.
  **Une exécution en échec, arrêtée ou coupée se reprend** (« Reprendre à l'étape en échec », sur sa page), dans la
  même exécution : les étapes réussies gardent leur résultat (ni relancées ni repayées), comme un échec rattrapé par sa
  suite « si échec » ; l'étape en échec et tout ce qui en dépend repartent de zéro, refaites en entier. Avant le clic,
  la page dit ce qui repart et ce qui est gardé ; les actions encore en attente d'une étape qui repart sont refusées
  (elle les refera, pas de mail envoyé deux fois). Les étapes gardent leur tâche du lancement ; le plafond est relu
  dans le scénario (relevé, il vaut aussitôt) et compte toute l'exécution, essais compris. On le compose dans une
  liste (qui marche partout) ou sur son schéma (React Flow) : on tire les liens, on les règle d'un clic, on déplace
  les étapes ; la page d'une exécution montre le même schéma, coloré par l'état de chaque étape, et ce qui s'est passé.
- **Hive confie des tâches à plusieurs agents en même temps** (deux au même agent restent l'une après l'autre).
- **Un agent peut te poser une question** (outil `demander`, paquet Notifications) : tu la reçois en notification et
  dans « À valider », avec les réponses qu'il propose ; il attend (4 heures au plus), puis reprend avec ta réponse, ou
  continue prudemment sans. Seulement quand il ne bloque personne : dans le chat ou pour une tâche confiée, il pose sa
  question dans sa réponse. Un redémarrage coupe l'attente (`src/core/questions.ts`).
- **Un agent dit quand il n'a pas pu faire sa tâche** (outil `tache_non_faite`, donné à toute exécution sauf le chat et
  Claude Code) : l'exécution finit **Erreur**, avec sa raison, et garde son compte rendu ; elle compte dans « N en
  erreur », un lancement planifié te prévient, une étape de scénario prend la branche d'erreur, et l'agent qui avait
  confié la tâche reçoit l'erreur avec le compte rendu. Sans lui, un agent qui expliquait poliment son échec finissait
  « Terminé ».
- **Un agent se lance de l'extérieur** (webhook, ligne « Appel externe » de ses réglages) : `POST /hooks/<agent>` avec
  sa clé d'API dans l'en-tête `Authorization: Bearer <clé>` (un raccourci sur le téléphone, un formulaire, un autre
  service). Il reçoit sa tâche habituelle, et ce qui a été envoyé (texte ou JSON, 64 Ko au plus) comme des données,
  jamais comme sa tâche ; la réponse ne donne que le numéro de l'exécution. Une clé par agent, montrée seulement à sa
  création (Hive n'en garde que l'empreinte) ; une nouvelle clé remplace l'ancienne ; agent inconnu, clé absente ou
  mauvaise donnent la même 401 (`src/api-hooks.ts`). Si une authentification est placée devant Hive, `/hooks/` doit
  passer sans elle (deploy/README.md).
- **Envoyer des mails** (paquet Mail, outil `mail_envoyer`) : tes comptes d'envoi se règlent dans Outils → Mail,
  plusieurs adresses possibles, avec « Envoyer un test ». Un **compte Google** s'ajoute en un clic : tu choisis ton
  adresse et tu acceptes chez Google, sans mot de passe. L'autorisation est limitée à l'envoi (`gmail.send` : Hive ne
  peut ni lire ni supprimer tes mails), révocable depuis ton compte Google, et l'envoi passe par l'API Gmail en HTTPS,
  sans les ports SMTP. Il faut une fois un identifiant OAuth Google, le même que pour Drive, mais Drive n'est pas
  nécessaire : Outils → Mail guide sa création (activer l'API Gmail ; voir aussi « Google Drive »). Un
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
  déjà (voir deploy/README.md, « Envoyer des mails ») ; ailleurs, ouvre-les en sortie vers ton serveur SMTP. Certains
  hébergeurs bloquent l'envoi de mails sortants : « Envoyer un test » le dit tout de suite (« Impossible de joindre… »).
- **Les fichiers** : un agent écrit un fichier (`fichier_ecrire`) ou un PDF (`pdf_creer`, à partir de Markdown : une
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
- **Au premier démarrage** (`data/agents` absent), les agents livrés avec Hive (`agents/` du dépôt : Hive, Carnet et
  Courrier) y sont copiés, avec les outils qu'ils déclarent. Une nouvelle version qui en apporte un l'ajoute une fois
  ; ensuite, ce sont des agents comme les autres (un agent livré supprimé ne revient pas : la liste de ceux déjà
  proposés est dans `data/agents/.agents-livres.json`).

Le cœur d'un harnais, en version simplifiée (le modèle complet gère aussi la réflexion, les refus et les pauses) :

```ts
export default defineHarness({
  name: 'Modèle',
  description: 'La boucle standard…',
  tools: [...carnetTools],
  defaults: { model: 'claude-opus-5-5', effort: 'medium', task: 'Fais ton travail habituel.' },

  async run(ctx) {
    const system = `${ctx.instructions()}\n\n${ctx.notes.forPrompt()}`;
    const messages: BetaMessageParam[] = [{ role: 'user', content: ctx.task }];

    for (let tour = 1; tour <= 15; tour++) {
      const reponse = await ctx.claude({ model: ctx.settings.model, max_tokens: 16000, system, messages, tools: ctx.toolDefinitions() });
      messages.push({ role: 'assistant', content: reponse.content });
      if (reponse.stop_reason !== 'tool_use') return textOf(reponse);
      messages.push({ role: 'user', content: await ctx.runTools(reponse.content) });
    }
    throw new Error('Trop de tours.');
  },
});
```

> [!TIP]
> Pour une boucle sur mesure : `npm run nouveau-harnais -- depenses "Dépenses"` copie le modèle dans
> `harnais/depenses/`, que tu adaptes librement ; choisis-le ensuite en créant l'agent sur le site. Un nouveau
> harnais, c'est du code : il arrive en production par un déploiement.

### Ce que la plateforme fournit au harnais

| `ctx.…` | Rôle |
|---|---|
| `claude(params)` | appel à l'API Claude, requête et réponse enregistrées dans le journal |
| `toolDefinitions()` | les outils de l'agent, au format de l'API |
| `conversation` | dans le chat : l'historique de la conversation, et `save()` pour le garder (sinon `null`) |
| `runTools(content)` | exécute les appels d'outils de Claude, selon leur niveau d'accès |
| `notes` | le carnet : les notes que lit l'agent (pour tous les agents, ou destinées à lui) |
| `state` | petites valeurs gardées d'une exécution à l'autre (ex. dernier mail traité) |
| `task`, `settings` | la tâche demandée, le modèle et l'effort choisis dans l'interface |
| `log()`, `signal` | une note dans le journal, l'annulation par le bouton « Arrêter » |

### Les niveaux d'accès des outils

| Accès | Exécution normale | En simulation |
|---|---|---|
| `lecture` | exécuté | exécuté |
| `ecriture` | exécuté | pas exécuté : Claude reçoit « [simulation] » |
| `validation` | mis en attente dans « À valider », exécuté si tu acceptes | pas exécuté |

**Activer un outil, c'est l'autoriser** : par défaut, il s'exécute (`lecture` ou `ecriture` selon ce qu'il fait),
sans rien te demander. « Avec ton accord » (`validation`) est un choix, outil par outil, dans l'onglet Outils de
l'agent.

Une demande en attente s'affiche avec une phrase lisible quand l'outil la fournit (« Supprimer la note n°3 « Ancienne
adresse » : obsolète »), et ta décision s'ajoute au journal de l'exécution qui l'a faite.

Le niveau de chaque outil se règle dans l'onglet Outils de l'agent, y compris pour ceux déclarés dans son harnais :
le code donne le niveau de départ, qui reste affiché quand tu l'as changé. Un outil qui écrit, passé en `lecture`, écrit
aussi en simulation. Deux exceptions : `web_search` et `web_fetch` sont exécutés par l'API Claude elle-même, Hive ne
peut ni les simuler ni les retenir ; et une tâche confiée à un autre agent (`agent_…`) ne peut pas être « avec ton
accord », car acceptée plus tard, sa réponse n'aurait plus personne à qui revenir.

## Le développement

La page **Développement** fait travailler **Claude Code** sur tes dépôts, avec ton **abonnement** Claude (Pro, Max…)
plutôt qu'avec la clé API, et lui donne accès à tes serveurs en SSH.

- **Un projet, c'est un agent** au harnais « Claude Code » (`harnais/claude-code/harnais.ts`) et le clone de son dépôt
  dans `data/espaces/<agent>/`. « Connecter un dépôt » clone le dépôt GitHub et crée l'agent : il se lance, se
  planifie (son horaire, dans ses réglages) et entre dans les scénarios comme les autres. Ses instructions vont dans le
  `CLAUDE.md` à la racine du dépôt, que Hive lit et joint à son prompt avec son rôle (instructions.md). Claude Code ne
  charge pas lui-même les réglages du dépôt (`.claude/`, `CLAUDE.md` des sous-dossiers), et chaque lancement a un
  HOME neuf, effacé ensuite : ni le dépôt ni une exécution précédente ne peuvent lui ajouter des hooks ou des
  permissions, ou envoyer le token ailleurs. Le token et le secret du pont sont masqués dans le journal, le résultat et
  la pull request.
- **Un tableau de tickets par projet** (page du projet, depuis Développement) : la page a trois onglets, **Tickets**
  (le tableau, ouvert par défaut ; le nombre de tickets qui attendent ton geste, bloqués ou à valider, sur l'onglet),
  **Dépôt** et **Réglages** (tout ce qui règle le projet au même endroit : le lancement automatique et son horaire, la
  tâche habituelle, le modèle, l'advisor, la vérification, le mode de fusion et le déploiement ; les trois premiers sont
  ceux de son agent, repris de sa page). Un ticket s'ouvre dans un panneau à droite,
  par-dessus le tableau (tout l'écran sur téléphone). Cinq colonnes, À faire, En cours, Bloqué, À valider et Fini.
  Tu écris les tickets (un titre, ce que Claude Code doit savoir) et tu les ordonnes ;
  « Traiter… » lance le premier, les N premiers, ceux que tu coches, ou tous. La tâche s'écrit en clair (« Traiter
  les tickets : tous », « Traiter les tickets : 3 premiers », « Traiter le ticket n°12 ») : un horaire ou une étape
  de scénario peut donner la même, et c'est la tâche par défaut d'un projet. Chaque ticket a sa branche
  (`hive/ticket-<n>-r<exécution>`) et son passage de Claude Code, puis Hive le range d'après ce qu'il observe :
  - des commits : la branche est publiée, avec sa pull request, et le ticket passe **À valider** (puis **Fini**
    quand la pull request est fusionnée) ;
  - une question (outil `ticket_question`) : **Bloqué**, la question sur le ticket ; ta réponse s'y ajoute et le
    ticket repart en tête de **À faire** ;
  - rien à changer, avec un bilan (outil `ticket_termine`) : **Fini** ; ni commit ni bilan : **Bloqué** ;
  - une erreur : **Bloqué**, avec ce qui s'est passé, et le traitement s'arrête (un échec ne revient jamais seul à
    faire : un horaire le retenterait chaque soir) ; « Arrêter » ou le seuil de l'abonnement : remis **À faire**.

  **Le mode de fusion**, choisi dans les réglages du projet : **pull request** (par défaut : tu relis et fusionnes),
  **fusion automatique** (Hive ouvre la pull request et la fusionne lui-même, en un commit ; si GitHub refuse, elle
  attend ta décision) ou **directement sur main** (Hive pousse sur la branche principale, sans pull request ; jamais
  en forçant : si elle a bougé, une pull request à la place). Avec les deux derniers, le ticket passe tout de suite
  **Fini** ; sans relecture, une erreur arrive dans la branche principale : à réserver aux projets qui ont des tests.
  « Publier » une branche restée dans l'espace de travail ouvre toujours une pull request.

  **La vérification** : dans les réglages du projet, une commande (par exemple `pnpm install --frozen-lockfile && pnpm
  typecheck && pnpm test`) que **Hive lance lui-même** après chaque travail qui a produit des commits, sur sa branche,
  toujours de la même façon : l'entrée fermée (rien ne peut attendre le clavier), `CI=true`, 10 minutes au plus puis
  tout est tué, et l'espace remis au propre ensuite (`src/core/verification.ts`). Son résultat (avec la fin de sa
  sortie) va sur le ticket et dans la pull request ; ratée, pas de fusion automatique ni de push direct : une pull
  request attend ta décision. Claude Code n'a alors pas à la lancer en entier : il installe ce qu'il faut et lance des
  commandes ciblées.

  **Le déploiement** : avec la fusion automatique ou le push direct, un réglage de plus, un serveur (de la liste des
  serveurs, plus bas) et une commande (par exemple `cd ~/mon-projet && ./deploy.sh`). Chaque fois qu'un travail arrive
  dans la branche principale, Hive lance cette commande lui-même, en SSH sur ce serveur, 15 minutes au plus
  (`src/core/deploiement.ts`) : c'est elle qui récupère le code et le met en ligne, Hive ne fait que la lancer. Le
  résultat va dans le bilan du ticket (avec la fin de la sortie s'il a raté) ; raté, le ticket reste **Fini** (le
  travail est déjà dans la branche principale) et la notification le dit. Pas de déploiement pour une pull request que
  tu fusionnes toi-même, ni sur un serveur « avec ton accord » (personne n'est là pour répondre) ; un déploiement raté
  ne se relance pas depuis Hive. La commande a les droits de l'utilisateur du serveur : sans relecture, ce que Claude
  Code a écrit part en ligne avec ces droits. Pas de déploiement sur le projet de Hive lui-même : redéployer son pod
  couperait Hive en pleine commande.

  **L'advisor Fable** : un interrupteur dans les réglages du projet (désactivé par défaut). Cochée, Hive lance Claude Code avec
  `--advisor fable` : il demande l'avis de Fable, un modèle plus fort, quand il le juge utile (en général avant de se
  lancer et avant de conclure). Le journal montre chaque consultation ; l'avis lui-même arrive chiffré. Chaque
  consultation relit toute la conversation, sans cache : elle compte dans la semaine de l'abonnement.

  **Personne au clavier** : les commandes de Claude Code tournent avec `CI=true` (npm, pnpm et les outils de test ne
  posent alors plus de question), 3 minutes par défaut et 10 au plus ; il a pour consigne de ne lancer aucune commande
  interactive (entrée fermée par `< /dev/null`). S'il ne fait plus rien depuis 10 minutes (une commande qui attend une saisie, une attente sans fin),
  une question arrive dans « À valider » (« Arrêter ce travail » ou « Laisser tourner ») ; sans réponse au bout de
  15 minutes, il est arrêté et le ticket passe **Bloqué** avec l'explication, puis Hive passe au suivant. Le temps
  qu'un outil de Hive attend ta réponse ne compte pas. Pendant une exécution, sa page dit depuis quand rien n'a bougé.

  **Un navigateur pour voir le rendu** (sur le serveur seulement) : Claude Code a un Chromium sans écran (le serveur
  MCP de Playwright, outils `mcp__navigateur`). Il lance le serveur de développement du projet en tâche de fond,
  ouvre les pages, clique, redimensionne la fenêtre (téléphone) et regarde des captures. Le navigateur n'ouvre que les
  adresses locales, ni Hive ni le lanceur ; les captures restent dans le dossier privé du lancement, effacé à la fin,
  jamais dans le dépôt. Ce que Claude Code a lancé est arrêté quand il a fini. Pas en simulation.

  Une notification à la fin (« 2 à valider, 1 bloqué »). Chaque ticket part de la branche principale : traités ensemble,
  ils donnent des pull requests indépendantes, qui peuvent se contredire. L'onglet Dépôt du projet montre :
  les branches de Hive (publiées ou non, avec « Publier » pour une publication ratée, et l'état de leur pull
  request), les derniers commits et les modifications non commitées (`src/core/tickets.ts`).
- **Une branche par tâche** : chaque exécution part de la branche principale à jour, travaille sur
  `hive/execution-<n>` et commite. À la fin, Hive commite ce qui ne l'a pas été, pousse la branche et ouvre une pull
  request : c'est là que tu relis et décides. Rien n'est jamais fait sur la branche principale, et Hive pousse vers
  l'adresse retenue à la connexion du projet, pas vers celle du clone (`src/core/espaces.ts`, `src/core/projets.ts`).
- **Claude Code en mode headless** (`claude -p`, flux `stream-json`), avec le token de `claude setup-token` rangé dans
  le coffre. Son environnement est construit de zéro (sans `.env`, avec un HOME à lui) : s'il annonce une autre source
  que l'abonnement (une clé API), l'exécution s'arrête avant de rien facturer. Le journal montre ce qu'il fait (fichiers
  lus et modifiés, commandes, résultats) ; il n'a que quelques outils (lire, modifier, `git`, `npm`, `pnpm`), le reste
  lui est refusé. Ses tokens s'ajoutent à ceux de l'exécution, sans coût : c'est l'abonnement (le bilan au journal donne
  leur équivalent au tarif de l'API).
- **La réserve** : Claude Code donne au début de chaque exécution où en sont la semaine et la session de ton abonnement
  (`rate_limit_event`), et Hive le redemande toutes les 10 minutes pendant le travail (une requête minuscule à
  Haiku). Hive le garde et l'affiche en alvéoles ; au seuil choisi (60 % de la semaine par défaut), rien ne se lance,
  et ce qui tourne s'arrête (au plus 10 minutes après), son travail commité sur sa branche
  (`src/core/claude-code.ts`). « Actualiser » le redemande aussi. Les plafonds en dollars ne s'appliquent pas : c'est
  l'abonnement.
- **Les outils de Hive pour Claude Code** : pendant une exécution, Hive ouvre un serveur MCP réservé à elle
  (`/mcp/execution`, avec un secret propre à l'exécution, fermé à la fin). Claude Code y trouve les outils activés pour
  l'agent dans son onglet Outils (carnet, mail, serveurs…), qui passent par `ctx.runTools` : niveaux d'accès,
  simulation et journal s'appliquent (`src/core/pont-mcp.ts`). Seulement quand Hive tourne en serveur (pas avec
  `npm run agent`).
- **Les serveurs** : Hive crée une paire de clés par serveur (la privée au coffre) ; la publique s'ajoute, précédée de
  `restrict`, dans le `~/.ssh/authorized_keys` d'un **utilisateur dédié** du serveur, jamais ton compte. La clé du
  serveur est retenue à la première connexion, puis exigée. Le paquet **Serveurs** (`serveurs_liste`,
  `serveur_commande`) s'active sur n'importe quel agent. Chaque serveur a son mode : **avec ton accord** (chaque
  commande t'arrive en question, avec sa raison, et l'agent attend ta réponse ; impossible dans le chat et pour une
  tâche confiée, où la commande est refusée) ou **automatique** (`src/core/serveurs.ts`, `src/tools/serveurs.ts`).
  Et son accès : **limité** (l'utilisateur dédié n'a aucun droit particulier) ou **complet** (sudo sans mot de passe,
  par un fichier `/etc/sudoers.d/<utilisateur>` dont la carte du serveur donne la commande : l'agent administre tout
  le serveur). L'agent le voit dans `serveurs_liste` ; « Tester la connexion » vérifie que `sudo -n` marche (accès
  complet), ou signale qu'il marche alors que l'accès est dit limité. Accès complet en automatique : ne donne le paquet
  Serveurs qu'à des agents qui ne lisent ni le web ni tes mails, qu'un texte piégé pourrait mener.
- **GitHub** : un jeton « fine-grained » limité aux dépôts choisis, avec Contents et Pull requests en écriture (et
  surtout pas Workflows), vérifié puis rangé dans le coffre (`src/core/github.ts`). Hive lance git avec les hooks
  neutralisés, la configuration globale ignorée, et le jeton dans l'environnement de la commande seulement.

### Installer Claude Code

En local (c'est là que la section fonctionne aujourd'hui), sur la machine où tourne Hive :

1. **Le programme** : installe Claude Code (installeur officiel : `curl -fsSL https://claude.ai/install.sh | bash`,
   voir la [doc d'installation](https://code.claude.com/docs/en/setup)). Il doit se trouver dans le `PATH` du processus
   Hive (`claude --version` dans le même terminal que `npm run dev`). `git` aussi.
2. **Le token de ton abonnement** : dans ton terminal, `claude setup-token` (abonnement Pro, Max…). Il ouvre une
   connexion dans le navigateur et affiche un token valable un an. Colle-le dans Développement → Comptes → Claude
   Code : il va dans le coffre et n'est plus affiché. Pas dans `.env`, et jamais dans une conversation (avec un
   assistant ou ailleurs) : il donne accès à ton abonnement.
3. **Vérifier** : la page indique la version de Claude Code, et « Actualiser » affiche le niveau de la semaine.

Pas de clé API pour Claude Code : si `ANTHROPIC_API_KEY` était dans son environnement, elle passerait avant le token et
tu paierais au tarif de l'API. Hive construit cet environnement sans elle (sans `.env`), et arrête l'exécution si
Claude Code annonce une autre source que l'abonnement.

### Pourquoi Claude Code n'est pas dans l'image de Hive

Claude Code exécute le code des dépôts qu'il travaille (`npm test`, des scripts…) et lit des contenus extérieurs
(changelogs, pages web). Dans le conteneur de Hive, il aurait les mêmes droits que Hive :

- la clé du coffre (`HIVE_VAULT_KEY`) est dans l'environnement du processus Hive, lisible par tout ce qui tourne sous
  le même utilisateur (`/proc/<pid>/environ`) ;
- `/data` contient la base et le coffre chiffré : avec la clé, tous les secrets (token, jetons Google et GitHub, clés
  SSH des serveurs, mots de passe SMTP).

Un dépôt piégé, ou une consigne cachée dans une page lue, suffirait alors à tout lire et à l'envoyer ailleurs. Sur le
serveur, Claude Code a donc son propre conteneur, dans le même pod que Hive : il ne voit que les clones, ni la base, ni
la clé du coffre, ni les processus de Hive (`src/core/lanceur.ts`, `deploy/claude-code/`). Il partage en revanche le
réseau du pod : voir [deploy/README.md](deploy/README.md), « Claude Code sur le serveur ».

> [!WARNING]
> **En local, pas de cloison** : Claude Code tourne sous le même utilisateur que Hive, et pourrait lire `data/` (base,
> clé du coffre) de la même façon. Ne connecte en local que des dépôts dont tu connais le code.

## Le carnet

Ta mémoire libre : préférences, règles, informations pratiques. Chaque note est lue soit par tous les agents (y
compris ceux créés plus tard), soit seulement par ceux que tu coches : ta banque concerne l'agent dépenses, pas
l'agent mails. Un agent ne reçoit jamais une note qui ne lui est pas destinée, ni dans son prompt, ni en cherchant :
c'est aussi une protection, car un agent qui lit du contenu extérieur (un mail piégé) ne peut pas divulguer ce qu'il
n'a jamais vu. Le filtre « Lues par… » de la page Carnet montre exactement ce que lit un agent.

Les outils `carnet_*` permettent aux agents de chercher, de lire et d'ajouter ce qu'ils apprennent, pour eux seuls ou
pour tous (choisir d'autres agents reste ta décision). Les notes écrites par un agent sont marquées comme telles.

**Tes retours** : sous le résultat d'une exécution terminée, « Ton retour » (« Bien » ou « À corriger », et ce que
l'agent doit retenir : « trop long, trois lignes au plus »). Le premier crée la note « Retours pour <agent> »,
épinglée et lue par cet agent seul ; les suivants y ajoutent une ligne datée, avec le numéro de l'exécution. L'agent
la relit donc en entier à chaque exécution (les harnais modèle et chat mettent le carnet dans leur prompt ; Claude Code
ne l'y met pas, et ses exécutions n'ont pas « Ton retour »). **Un refus dans « À valider »** peut aussi dire pourquoi
(« Refuser », puis un motif facultatif) : pour n'importe quel agent, le motif s'ajoute à la même note, avec l'outil
refusé (`Refusé (mail_envoyer) : pas de CDD`), et figure dans le journal de l'exécution ; la ligne ne reprend pas le
résumé de l'action, écrit par l'agent. Sans motif, rien ne change. Tu lis cette note, la réécris ou la condenses
dans le carnet comme les autres : son numéro est gardé dans l'état de l'agent (`retours_note`), si bien qu'une note
renommée reçoit encore les retours suivants ; supprimée, le retour suivant en recrée une. C'est une note comme les autres : un agent qui a les outils du carnet peut aussi la modifier,
et elle compte dans les 20 000 caractères d'épinglées (`ajouterRetour`, `src/core/notes.ts`).

Le harnais modèle met le carnet dans le prompt système, sans le laisser grossir avec lui :

- **les notes épinglées** y sont en entier : tes règles s'appliquent à chaque exécution sans que l'agent ait à
  penser à les chercher. Une note que tu écris est épinglée par défaut ; une note écrite par un agent ne l'est pas ;
- **les autres** n'y figurent que par leur titre (les 100 plus récentes) : l'agent lit avec `carnet_lire` celles qui
  concernent sa tâche ;
- au-delà de 20 000 caractères d'épinglées (environ 5 000 tokens), les plus anciennes passent dans la liste des titres.
  La page Carnet affiche ce que pèsent les épinglées.

Ce prompt est envoyé à chaque tour de la boucle : le harnais le met en cache (`cache_control`), si bien qu'à partir du
deuxième tour il est relu depuis le cache pour une fraction du prix. Le journal de chaque tour montre combien de
tokens viennent du cache. Un harnais qui préfère faire chercher plutôt que tout donner n'a qu'à retirer
`ctx.notes.forPrompt()` de sa boucle.

## Le chat

La page Chat parle à **Hive**, un agent comme les autres, avec le harnais « chat » (`harnais/chat/harnais.ts`) :
son harnais est lisible et modifiable, son rôle se modifie sur sa page.

- **Il répond lui-même** quand il le peut, avec le carnet et le web.
- **Il confie le reste** à tes agents. Chaque agent est un outil pour lui (`agent_depenses`…, fournis par
  `agentTools()` dans `src/tools/agents.ts`), décrit par sa description (`agent.json`) : c'est elle qui lui permet
  de choisir. Un agent créé sur le site apparaît tout de suite, et un agent ne se confie pas de tâche à lui-même.
  Hive peut en solliciter plusieurs, puis faire la synthèse.
- **Tout est tracé** : chaque message est une exécution de Hive, et chaque tâche confiée une exécution de l'agent
  concerné, rattachée à la première et visible dans l'Historique. Pendant qu'il travaille, le chat montre ce qu'il
  fait (« Cherche sur le web… », « Confie une tâche à Dépenses »), puis sa réponse pendant qu'elle s'écrit : le chat
  la lit en flux (`callClaude` dans `src/core/runner.ts`), et la page la relit toutes les 400 ms.
- **Les règles tiennent** : l'agent appelé garde ses outils et ses niveaux d'accès (ses actions sensibles
  arrivent dans « À valider »), et ne voit que ses notes du carnet. Hive ne reçoit que sa réponse finale. Une
  simulation se transmet, et les délégations en chaîne sont limitées à deux niveaux.
- **Les actions « À valider » se décident dans la conversation** : celles de Hive et des agents à qui il a confié
  une tâche s'affichent sous sa réponse, comme dans la page « À valider » (aperçu d'un mail, paramètres exacts,
  Accepter ou Refuser avec un motif). Une fois décidées, une ligne dit ce qu'il en est. Hive ne l'apprend pas : son
  historique ne change pas.
- **La conversation est gardée** au format de l'API (réflexions et résultats d'outils compris) et renvoyée à
  chaque message, avec le cache de prompt : d'un message à l'autre, ce qui a déjà été envoyé coûte peu.
- **À la voix** : le bouton micro dicte ton message (dans Chrome, sur ordinateur comme sur Android). Le texte s'ajoute
  à ce que tu as écrit, et rien ne part sans que tu appuies sur Envoyer. Chrome envoie le son à son service de
  reconnaissance (Google) ; le bouton n'apparaît pas dans les navigateurs qui n'ont pas la dictée (Firefox).
- **En conversation vocale** (bouton à côté du micro) : un calque plein écran s'ouvre par-dessus le chat, avec la
  trame d'alvéoles et l'alvéole de Hive au centre. Tu parles : ses voisines s'allument mot après mot, en miel, et ta
  phrase s'affiche puis part toute seule à la pause (rien n'attend « Envoyer »). Il réfléchit : les alvéoles se
  remplissent l'une après l'autre. Il parle : des ondes partent de la grappe, en pervenche, et sa réponse s'affiche en
  sous-titre pendant qu'elle est lue, puis il t'écoute de nouveau. La réponse est courte, comme à l'oral : une phrase
  si possible, la réponse d'abord (« Tu as dépensé 47 euros en courses depuis lundi. »), sans détail si tu ne le
  demandes pas. C'est la consigne ajoutée à ton message (`VOICE_NOTE` dans `src/api-chat.ts`) ; s'il confie la
  question à un agent, il ne lui demande que ce qu'il faut pour répondre. Pour répondre plus vite, Hive réfléchit en
  effort faible à l'oral (l'écrit garde l'effort réglé pour l'agent). Le chat garde tout l'échange. Un toucher sur
  l'alvéole coupe la lecture. Pour finir, dis « terminé » (ou « stop », « arrête », « c'est tout », « merci, c'est
  tout », « au revoir », avec ou sans « Hive ») : la formule seule n'est pas envoyée à Hive, qui répond « À plus tard »
  et ferme ; une phrase plus longue (« termine ma liste de courses ») lui part normalement. Le mot marche quand il
  t'écoute, pas pendant qu'il parle (le micro est alors coupé). Trois silences de suite, « Terminer », Échap ou l'app en
  arrière-plan arrêtent tout aussi.
- **La personnalité de Hive** (Réglages, « Personnalité de Hive ») : deux textes libres, à l'écrit et à l'oral. Des
  styles tout faits (Direct, Chaleureux, Pince-sans-rire, Majordome) remplissent le texte en un clic, et tu peux le
  retoucher. Vide, c'est le ton de son rôle. La personnalité écrite s'ajoute à son rôle dans le prompt système (en
  vocal, Hive suit plutôt la consigne jointe au message), et la personnalité orale s'ajoute à cette consigne, où
  elle a le dernier mot. Elles sont gardées sur le serveur (dans l'état
  de l'agent Hive, `personnalite`) et valent pour tous les appareils.
- **La voix qui lit** : les voix françaises **Chirp 3 HD** de Google (Aoede par défaut), si une clé est enregistrée
  dans Réglages → Voix. Hive relaie chaque phrase à Google (`src/api-voice.ts`) et le navigateur joue le son, la
  phrase suivante se préparant pendant la lecture. Dans la console Google Cloud, active l'API Cloud Text-to-Speech
  (facturation activée ; le premier million de caractères par mois est gratuit, de quoi lire des milliers de réponses
  d'une phrase), crée une clé d'API limitée à cette API, et colle-la dans Réglages : Hive la vérifie en demandant à
  Google ses voix françaises, puis la chiffre dans le coffre. Le texte lu part chez Google.
  - Sans clé (en local, par exemple), ou si Google ne répond pas, la voix française de l'appareil prend le relais
    (synthèse du navigateur). La voix et la vitesse se choisissent dans Réglages, pour chaque appareil
    (`web/src/voice.tsx`) ; par défaut, la première voix de Google.
- **Des fichiers joints** : glisse-les sur la page ou choisis-les avec le trombone (images JPEG, PNG, GIF, WebP,
  PDF, fichiers texte : txt, md, csv, json… ; 10 fichiers et 20 Mo au plus par message). Ils sont envoyés une fois à
  l'API Files d'Anthropic, et le message les cite par leur `file_id` (`ctx.attachments` dans le harnais) : la
  conversation ne garde que cette référence, les messages suivants peuvent encore s'y rapporter. Un fichier envoyé
  ne peut pas être retéléchargé ; il est supprimé chez Anthropic avec la conversation. Hive les lit lui-même : une
  tâche confiée à un autre agent ne reçoit que le texte de la tâche, pas les fichiers.
- **Discuter d'un rapport** : sur la page d'une exécution terminée (le rapport des dépenses reçu en notification…),
  « Discuter » ouvre une conversation avec Hive, qui a le rapport sous les yeux (joint au message comme un document,
  `ctx.conversation.about` dans le harnais) et peut redemander des précisions à l'agent qui l'a écrit.

Les réponses sont affichées en Markdown par un petit moteur maison qui ne produit jamais de HTML brut : une réponse
peut recopier du contenu venu du web, et rien ne doit pouvoir s'exécuter dans l'interface.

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

## Sur ton téléphone

Hive est une app installable (PWA) : sur Android, Chrome propose « Installer » (ou menu ⋮, « Ajouter à l'écran
d'accueil »), et Hive s'ouvre alors comme une app, directement sur le chat. Dans **Réglages**, « Activer sur cet
appareil » abonne le téléphone aux notifications, sujet par sujet :

- **Actions à valider** : une seule notification, mise à jour (« 3 actions attendent ta décision ») ; un toucher
  ouvre « À valider ».
- **Réponses de Hive**, seulement quand tu n'es pas dans la conversation (la page Chat signale qu'elle est à
  l'écran ; une réponse arrivée sous tes yeux n'est pas notifiée).
- **Erreurs des agents lancés tout seuls** (planification, nouveauté), puisque personne n'était là pour les voir.
- **Messages des agents** : l'outil `notifier` (paquet Notifications, à activer pour un agent) lui permet de te
  prévenir lui-même.
- **Fin des scénarios** : un scénario terminé, avec le début de son résultat final ; un toucher ouvre son exécution.
  Un appareil abonné avant l'arrivée de ce sujet doit le cocher dans Réglages.

La page **Notifications** garde les 200 dernières envoyées, même quand aucun appareil n'est abonné au sujet ou que
le téléphone ne les affiche pas. Le menu compte celles que tu n'as pas encore vues ; sur le téléphone, c'est la
cloche de la barre fine du haut (sur le Chat, dans la barre de la conversation). Chacune dit ce que Hive sait de son envoi : « Envoyée » (le service de push l'a acceptée ; Hive ne voit pas si
le téléphone l'a affichée), un échec, ou « Aucun appareil abonné ». La notification de test d'un appareil n'y est pas.

<details>
<summary><b>Comment ça marche</b></summary>

Web Push, le standard des navigateurs. Le téléphone s'abonne auprès du service de push de son navigateur (Google
pour Chrome) ; Hive y envoie chaque notification chiffrée de bout en bout avec les clés de l'abonnement, signée par
sa paire de clés VAPID (créée au premier usage, rangée dans le coffre). Google la transmet sans pouvoir la lire.
Seule la sortie HTTPS du serveur sert ; le service worker (`web/public/sw.js`) affiche la notification et ouvre la
bonne page. Les déclencheurs sont dans `src/core/notifications.ts` : ils écoutent le journal des exécutions plutôt
que d'être semés dans le code.

</details>

## Les outils supplémentaires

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

## La connexion

Hive a son propre mot de passe (12 caractères au moins ; Hive n'en garde que l'empreinte scrypt). La première fois, il
se choisit avec le **code de première connexion**, écrit dans les journaux du serveur et renouvelé à chaque démarrage :
personne d'autre que celui qui a la main sur le serveur ne peut le choisir. Une session dure 30 jours et se prolonge à
chaque visite ; Réglages → Connexion pour changer le mot de passe (les autres appareils sont déconnectés), déconnecter
les autres appareils ou se déconnecter.

- **Tout est protégé par défaut** : chaque route demande une session, sauf la page de connexion, les fichiers de
  l'interface, `/healthz` et `POST /hooks/<agent>` (qui a sa clé d'API). Une route ajoutée plus tard l'est d'office, et
  un test le vérifie route par route (`src/api-auth.ts`, `test/connexion.test.ts`).
- **Le cookie** est `HttpOnly`, `SameSite=Lax`, et `Secure` quand `HIVE_URL` est en https. Les requêtes qui modifient
  quelque chose doivent venir de `HIVE_URL` (refusées depuis la page d'un autre site).
- **Les essais sont limités par adresse** : après 5 erreurs en 15 minutes, 5 s d'attente, puis le double à chaque
  erreur (15 minutes au plus). Jamais de blocage pour tout le monde. Hive prend l'adresse ajoutée par le relais placé
  devant lui (Traefik).
- **Mot de passe oublié** : `npm run mot-de-passe-oublie`, là où sont les données (sur Kubernetes :
  `kubectl exec deploy/hive -- node src/mot-de-passe-oublie.ts`), efface le mot de passe et ferme toutes les sessions ;
  Hive demande alors un nouveau mot de passe, avec un nouveau code dans ses journaux.

## Le coffre

Les secrets (clé API Claude, jetons des serveurs MCP, identifiants Google) sont chiffrés en AES-256-GCM dans la base.
L'API et l'interface ne renvoient que leurs noms, et Claude ne les voit jamais. La clé de chiffrement vient de
`HIVE_VAULT_KEY`, ou de `data/vault.key` créée au premier secret.

> [!IMPORTANT]
> Sauvegarde la clé du coffre : sans elle, les secrets sont perdus.

Dans la configuration d'un serveur MCP, `{{secret:NOM}}` est remplacé par le secret au moment de la connexion, et
`{{data}}` par le dossier de données de Hive.

## La sauvegarde

Dans **Réglages**, ligne « Sauvegarde », colle le lien d'un dossier de ton Google Drive (Hive doit y être connecté,
dans Outils). Chaque nuit à 3 h, et avec « Sauvegarder maintenant », Hive y envoie
`hive-sauvegarde-AAAA-MM-JJ_HHhMM.enc` (`src/core/backup.ts`) :

- **Ce qui est gardé** : une copie cohérente de la base, prise sans arrêter Hive (`hive.db` : réglages des agents,
  carnet, conversations, historique, coffre), les consignes des agents (`data/agents/`) et l'espace du serveur MCP
  Fichiers (`data/fichiers/`). Les caches ne partent pas : index du registre MCP, cache npm (`home/`), copie locale du
  budget Actual (`mcp/`, retéléchargée depuis le serveur Actual).
- **Chiffrée** (AES-256-GCM) avec une clé tirée de la clé du coffre : Google ne peut pas la lire. **Garde cette clé
  ailleurs que sur le serveur** (gestionnaire de mots de passe) : sans elle, ni la sauvegarde ni les secrets ne se
  relisent. C'est `HIVE_VAULT_KEY` si tu l'as définie (sur nipoji :
  `kubectl -n site get secret hive-env -o jsonpath='{.data.HIVE_VAULT_KEY}' | base64 -d`), sinon le contenu du fichier
  `data/vault.key`, que la sauvegarde n'emporte pas.
- **Sans Kubernetes aussi** : c'est Hive qui sauvegarde (il lui faut seulement `tar`, présent sur Linux, macOS et
  Windows 10 et plus).
- **Rotation** : les 7 dernières, puis la plus récente de chaque semaine pendant 4 semaines. Un échec envoie une
  notification (sujet erreurs) et s'affiche en rouge dans Réglages.

Pour restaurer :

1. Télécharge la sauvegarde depuis Drive, puis
   `HIVE_VAULT_KEY=… node scripts/dechiffrer-sauvegarde.ts hive-sauvegarde-….enc` (la clé, ou
   `HIVE_VAULT_KEY=$(cat data/vault.key)`) et `tar -xzf hive-sauvegarde-….tar.gz` : tu obtiens `hive.db`, `agents/`
   et `fichiers/`.
2. Arrête Hive, remplace dans son dossier de données `hive.db` (supprime `hive.db-wal` et `hive.db-shm`), `agents/`
   et `fichiers/`, puis relance-le avec la même clé du coffre.
   - Sans Kubernetes : le dossier `data/` (ou `DATA_DIR`), et la même `HIVE_VAULT_KEY` ou le même `data/vault.key`.
   - Sur nipoji : `kubectl -n site scale deploy/hive --replicas=0`, remplace les fichiers dans le volume `hive-data`
     (par exemple avec un pod temporaire qui le monte, et `kubectl cp`), puis `--replicas=1`. Le Secret `hive-env`
     doit garder la même `HIVE_VAULT_KEY`.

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

## Déboguer un harnais

- **Dans l'interface** : le journal d'une exécution est découpé en tours. Pour chacun : la requête exacte (prompt
  système, historique, outils), la réponse avec le résumé de la réflexion, les outils appelés et leurs résultats.
  « Rejouer en simulation » relance la même tâche sans rien écrire.
- **Dans le terminal** : `npm run agent -- carnet "Que sais-tu de moi ?"` affiche le journal en direct
  (`--detail` pour tout voir, `--simulation` pour ne rien écrire).
- **Pas à pas** : `npm run agent:debug -- carnet "…"` attend un débogueur sur le port 9229 (WebStorm : Run → Attach to
  Node.js/Chrome). Node 24 exécute le TypeScript directement : les points d'arrêt se posent dans les fichiers `.ts`.
- **Modifier depuis l'interface** : onglet Harnais → Modifier. Le rôle (`instructions.md`) se modifie partout, c'est
  une donnée ; le code du harnais seulement en local (`npm run dev`) : en production, il vient du dépôt.

## Commandes

| Commande | Rôle |
|---|---|
| `npm run dev` | API (redémarre quand le code change) et interface |
| `npm run agent -- <id> [--simulation] [--detail] "tâche"` | lancer un agent dans le terminal |
| `npm run agent:debug -- <id> "tâche"` | la même chose, en attendant le débogueur |
| `npm run nouveau-harnais -- <id> "Nom"` | créer un harnais sur mesure à partir du modèle (les agents se créent sur le site) |
| `npm run apercu` | l'interface sur des données jetables, mot de passe déjà posé (voir CLAUDE.md) : pour regarder le rendu |
| `npm test` | les tests, avec un faux Claude : rien n'est facturé |
| `npm run typecheck` | vérifier les types (serveur et interface) |
| `npm run build` | construire l'interface (`web/dist`), servie par l'API en production |
| `npm start` | lancer le serveur de production |
| `npm run mot-de-passe-oublie` | effacer le mot de passe de Hive et fermer les sessions (voir « La connexion ») |

## Configuration

| Variable | Rôle | Par défaut |
|---|---|---|
| `ANTHROPIC_API_KEY` | clé de l'API Claude, si elle n'est pas saisie dans Réglages | (aucune) |
| `HIVE_VAULT_KEY` | clé du coffre, 32 octets en base64 (`openssl rand -base64 32`) | `data/vault.key` |
| `HIVE_URL` | adresse publique de l'interface : redirections OAuth, cookie `Secure` en https, seule origine acceptée pour les modifications | `http://localhost:5173` |
| `PORT`, `HOST` | écoute de l'API | `3000`, `127.0.0.1` |
| `DATA_DIR` | dossier des données | `./data` |
| `FUSEAU` | fuseau horaire de la planification | `Europe/Paris` |

Dans `data/` : `hive.db` et `agents/` (tes données et tes agents, à sauvegarder), `vault.key` (à sauvegarder si elle
n'est pas dans `HIVE_VAULT_KEY`) et `registre-mcp.db` (le cache du registre, reconstruit chaque nuit, inutile à
sauvegarder).

## Organisation du code

```
harnais/
  modele/             la boucle standard (et le rôle proposé à un nouvel agent)
  chat/               la boucle du chat principal
  claude-code/        confie la tâche à Claude Code (headless, abonnement), sur le dépôt de l'agent
agents/               les agents livrés (Hive, Carnet), copiés dans data/agents au premier démarrage
src/
  sdk.ts              ce qu'un harnais importe : defineHarness, defineTool, defineServerTool, textOf, z
  tools/              les paquets d’outils intégrés (carnet, web, google-drive, mail, fichiers-travail)
                      et leur liste (packs.ts),
                      et les autres agents comme outils (agents.ts)
  core/
    runner.ts         lance une exécution et prépare le contexte ctx
    tools.ts          niveaux d'accès, simulation, mise en attente
    journal.ts        le journal des exécutions
    notes.ts, state.ts, approvals.ts, settings.ts, scheduler.ts
    mail.ts           l'envoi de mails : comptes SMTP ou Google (API Gmail), pièces jointes, limite par jour
    claude-code.ts    l'abonnement Claude Code : token, seuil, niveau de la semaine et de la session
    espaces.ts        les espaces de travail de Claude Code : une branche par exécution, git sûr
    projets.ts        les projets : connecter un dépôt (clone + agent), leur liste
    github.ts         le jeton GitHub, les dépôts, les pull requests
    serveurs.ts       les serveurs SSH : clés, clé du serveur retenue, exécution d'une commande
    pont-mcp.ts       le pont MCP par lequel Claude Code appelle les outils de Hive
    lanceur.ts        lancer Claude Code : directement, ou par le lanceur de son conteneur (serveur)
    run-files.ts      les fichiers d'une exécution : cloisonnés, passés d'une étape à l'autre, effacés à la fin
    shared-files.ts   le dossier partagé (data/fichiers), aux chemins confinés
    pdf.ts            un PDF à partir de Markdown
    scenario-graph.ts la forme d'un scénario (étapes, liens) et les règles du graphe, en fonctions pures
    scenarios.ts      les scénarios, et le moteur qui lance leurs étapes
    conversations.ts  les conversations du chat
    push.ts, notifications.ts  l'envoi des notifications et quand les envoyer
    vault.ts          le coffre
    auth.ts           la connexion : mot de passe, sessions, essais limités
    mcp.ts            le client MCP
    catalog.ts        la sélection vérifiée
    mcp-registry.ts   l'index local du registre et la popularité
    registry.ts       les harnais et les agents : chargement, création, modification, suppression
    toolsources.ts    les outils effectifs d'un agent
    db.ts             la base SQLite et ses migrations
  app.ts              le serveur web (la connexion devant tout, src/api-auth.ts), écouté par server.ts
  api.ts, api-tools.ts, api-chat.ts, api-push.ts, api-hooks.ts, api-scenarios.ts, api-mail.ts, api-files.ts, api-dev.ts,
  server.ts, cli.ts
web/                  l'interface (React, Vite) ; public/ : manifeste, service worker et icônes de l'app
test/                 les tests (faux Claude, vrai serveur MCP local, Google et registre simulés)
docs/                 les captures de ce README
```

Sous le capot : Node 24 (TypeScript exécuté directement), Fastify, SQLite intégré à Node (`node:sqlite`), le SDK
Anthropic, le SDK MCP, Zod, croner, et React avec Vite pour l'interface.

## État du projet

Hive tourne sur un serveur personnel (k3s, derrière une authentification) : voir [deploy/README.md](deploy/README.md).
Les premiers vrais agents (budget, mails) sont à venir. Ce qui reste à faire ou à vérifier est listé dans
[TODO.md](TODO.md).

Identité visuelle inspirée de [Sillage](https://marlburrow.github.io/sillage/). Les captures montrent des données de
démonstration.
