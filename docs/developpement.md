# Le développement avec Claude Code

[← Le README](../README.md) · [Agents](agents.md) · [Scénarios](scenarios.md) · [Chat](chat.md) · [Carnet](carnet.md) · [Outils](outils.md) · [Développement](developpement.md) · [Exploitation](exploitation.md)

La page Développement confie des tickets à Claude Code, sur tes dépôts, avec ton abonnement Claude.

<p align="center">
  <img src="developpement.jpg" alt="Le tableau de tickets d'un projet : à faire, en cours, bloqué, à valider, fini." width="900">
</p>

## Comment ça marche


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

## Installer Claude Code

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

## Pourquoi Claude Code n'est pas dans l'image de Hive

Claude Code exécute le code des dépôts qu'il travaille (`npm test`, des scripts…) et lit des contenus extérieurs
(changelogs, pages web). Dans le conteneur de Hive, il aurait les mêmes droits que Hive :

- la clé du coffre (`HIVE_VAULT_KEY`) est dans l'environnement du processus Hive, lisible par tout ce qui tourne sous
  le même utilisateur (`/proc/<pid>/environ`) ;
- `/data` contient la base et le coffre chiffré : avec la clé, tous les secrets (token, jetons Google et GitHub, clés
  SSH des serveurs, mots de passe SMTP).

Un dépôt piégé, ou une consigne cachée dans une page lue, suffirait alors à tout lire et à l'envoyer ailleurs. Sur le
serveur, Claude Code a donc son propre conteneur, dans le même pod que Hive : il ne voit que les clones, ni la base, ni
la clé du coffre, ni les processus de Hive (`src/core/lanceur.ts`, `deploy/claude-code/`). Il partage en revanche le
réseau du pod : voir [deploy/README.md](../deploy/README.md), « Claude Code sur le serveur ».

> [!WARNING]
> **En local, pas de cloison** : Claude Code tourne sous le même utilisateur que Hive, et pourrait lire `data/` (base,
> clé du coffre) de la même façon. Ne connecte en local que des dépôts dont tu connais le code.
