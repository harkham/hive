# Hive en détail

Le [README](../README.md) présente les fonctions de Hive et la façon de l'installer. Ce document les reprend une à
une avec leurs règles, leurs limites et l'endroit du code où elles vivent.

- [Les agents et leurs exécutions](#les-agents-et-leurs-exécutions)
- [Les niveaux d'accès des outils](#les-niveaux-daccès-des-outils)
- [Les scénarios](#les-scénarios)
- [Le chat](#le-chat)
- [Le carnet](#le-carnet)
- [Les outils](#les-outils)
- [Sur ton téléphone](#sur-ton-téléphone)
- [La connexion et le coffre](#la-connexion-et-le-coffre)
- [Écrire un harnais](#écrire-un-harnais)
- [Déboguer un harnais](#déboguer-un-harnais)

## Les agents et leurs exécutions

```mermaid
flowchart LR
    D["<b>Déclencheur</b><br/>bouton · horaire · nouveauté<br/>chat · scénario · webhook · terminal"] --> H["<b>Harnais</b><br/>harnais/…/harnais.ts<br/>prépare le prompt, envoie la requête,<br/>exécute les outils, recommence"]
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
        CA["<b>carnet/</b>, <b>courrier/</b><br/>agent.json · instructions.md"]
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

- **Un harnais** (`harnais/<id>/harnais.ts`) : la boucle `run(ctx)` et les outils de base. C'est du code, dans le
  dépôt : tu le lis, le modifies (en local) et le suis au débogueur. Il est partagé par tous les agents qui l'ont
  choisi : le modifier change leur comportement à tous.
- **Un agent** (`data/agents/<id>/`) : `agent.json` (nom, description, harnais choisi) et `instructions.md` (son rôle,
  relu à chaque exécution). Il se crée depuis le site (**Nouvel agent**), est utilisable tout de suite, sans
  redémarrage ni déploiement, et son nom, sa description et son rôle se modifient sur sa page, aussi en production.
  Ses outils, son modèle et sa planification se règlent dans ses onglets.
- **Au premier démarrage** (`data/agents` absent), les agents livrés avec Hive (`agents/` du dépôt : Hive, Carnet et
  Courrier) y sont copiés, avec les outils qu'ils déclarent. Une nouvelle version qui en apporte un l'ajoute une fois ;
  ensuite, ce sont des agents comme les autres (un agent livré supprimé ne revient pas : la liste de ceux déjà
  proposés est dans `data/agents/.agents-livres.json`).

### Quand un agent travaille

- **À la demande** : le bouton Lancer de sa page, avec sa tâche habituelle ou une autre, en vrai ou en simulation.
- **À heure fixe, ou seulement s'il y a du nouveau** : avec l'option « Seulement s'il y a du nouveau » (onglet
  Réglages), Hive appelle lui-même, à chaque échéance de l'horaire, un outil en lecture de l'agent (par exemple un outil
  qui liste les dernières transactions, avec `{"limit": 1}`), sans Claude, donc sans coût. Il garde l'empreinte du
  résultat et ne lance l'agent que si elle a changé, en lui donnant le nouveau résultat. Le premier résultat sert de
  référence ; une vérification en échec ne lance rien et s'affiche dans les réglages ; du nouveau pendant que l'agent
  travaille est repris à l'échéance suivante (`src/core/watch.ts`).
- **De l'extérieur** (webhook, ligne « Appel externe » de ses réglages) : `POST /hooks/<agent>` avec sa clé d'API
  dans l'en-tête `Authorization: Bearer <clé>` (un raccourci sur le téléphone, un formulaire, un autre service). Il
  reçoit sa tâche habituelle, et ce qui a été envoyé (texte ou JSON, 64 Ko au plus) comme des données, jamais comme sa
  tâche ; la réponse ne donne que le numéro de l'exécution. Une clé par agent, montrée seulement à sa création (Hive
  n'en garde que l'empreinte) ; une nouvelle clé remplace l'ancienne ; agent inconnu, clé absente ou mauvaise donnent
  la même 401 (`src/api-hooks.ts`). Si une authentification est placée devant Hive, `/hooks/` doit passer sans elle
  ([deploy/README.md](../deploy/README.md)).
- **Pour un autre agent** : Hive (le chat) confie des tâches à plusieurs agents en même temps (deux au même agent
  restent l'une après l'autre), et une étape de scénario est une exécution de son agent.

### Les garde-fous d'une exécution

- **Un plafond de dépenses** (onglet Réglages de l'agent, en dollars par mois) : au-delà, l'agent ne travaille plus
  jusqu'au 1er du mois suivant. C'est vérifié avant chaque requête à Claude (une exécution en cours s'arrête aussi, au
  plus une requête de dépassement) et à chaque échéance (aucune exécution n'est alors créée), avec une notification par
  agent et par mois (`src/core/budget.ts`). Le montant du mois, en bas du menu, mène à « Dépenses Claude » : ce que
  chaque agent a coûté depuis le 1er, face à son plafond.
- **Un agent peut te poser une question** (outil `demander`, paquet Notifications) : tu la reçois en notification et
  dans « À valider », avec les réponses qu'il propose ; il attend (4 heures au plus), puis reprend avec ta réponse, ou
  continue prudemment sans. Seulement quand il ne bloque personne : dans le chat ou pour une tâche confiée, il pose sa
  question dans sa réponse. Un redémarrage coupe l'attente (`src/core/questions.ts`).
- **Un agent dit quand il n'a pas pu faire sa tâche** (outil `tache_non_faite`, donné à toute exécution sauf le chat) :
  l'exécution finit **Erreur**, avec sa raison, et garde son compte rendu ; elle compte dans « N en erreur », un
  lancement planifié te prévient, une étape de scénario prend la branche d'erreur, et l'agent qui avait confié la tâche
  reçoit l'erreur avec le compte rendu. Sans lui, un agent qui expliquait poliment son échec finissait « Terminé ».
- **La simulation** : « Rejouer en simulation » relance la même tâche sans rien écrire (voir les niveaux d'accès).

## Les niveaux d'accès des outils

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

## Les scénarios

Un scénario (menu Scénarios) est un programme complet que tu composes : un but (la consigne principale), des étapes,
et ce qui suit chacune (`src/core/scenario-graph.ts`, `src/core/scenarios.ts`).

- **Une étape** est un agent avec sa consigne (vide : sa tâche habituelle), ou une **question pour toi** (« Demander » :
  tu la reçois en notification et tu y réponds dans « À valider » ou sur la page de l'exécution, où tu vois le résultat
  de l'étape d'avant ; ta réponse choisit la suite, et l'étape suivante la reçoit comme une consigne de ta part).
- **Ensuite** : une étape réussie, échouée ou dans tous les cas mène à une ou plusieurs étapes, ou à la fin. Plusieurs
  suites partent **en même temps** ; une étape qui en suit plusieurs les attend toutes (une branche non prise ne la
  bloque pas). Le même agent dans deux branches en même temps : la seconde attend qu'il ait fini.
- **Des sorties nommées** (« Du nouveau », « Rien de nouveau ») : l'agent choisit la sienne avec un outil qu'il ne
  reçoit qu'à ce moment-là ; sans choix, la suite par défaut, sinon c'est un échec.
- **Un retour** (un lien vers une étape déjà passée) fait une boucle, avec un nombre de tours maximum : l'étape
  relancée reçoit le résultat de celle qui la renvoie. Tours épuisés, l'agent le sait ; s'il renvoie encore, le
  scénario s'arrête en échec (rien n'est fait à sa place, comme envoyer une lettre jugée mauvaise).
- **Pour chaque** : l'étape tourne une fois par élément de la liste que lui donne l'étape d'avant (outil de liste,
  20 éléments au plus), puis les réponses sont rassemblées pour la suite.

Chaque étape reçoit le but, sa consigne et les résultats des étapes qui mènent à elle, présentés comme des données ;
c'est une exécution normale de son agent (elle peut te poser une question ; ses actions « avec ton accord » arrivent
dans « À valider » ; le scénario les attend seulement si l'étape a l'option « attendre mes décisions », 12 heures au
plus : la suite reçoit tes décisions, et une action acceptée qui échoue fait échouer l'étape). On le lance à la main,
en simulation ou selon un horaire.

- **Fin et échec** : un échec sans suite prévue arrête le scénario (pas un arrêt : il ne suit jamais la suite « si
  échec »), qui dit pourquoi et te prévient s'il a été lancé par l'horaire. Un scénario terminé t'envoie son résultat
  final (sujet « Fin des scénarios » : « Scénario « Bilan du mois » : terminé », suivi du début de ce qu'a rendu la
  dernière étape).
- **Garde-fous** : un plafond en dollars par exécution, vérifié avant chaque requête à Claude de chaque étape et des
  tâches qu'elles confient (aussi en simulation), et 30 exécutions d'étapes au plus. Un scénario ne tourne pas deux
  fois à la fois, et il est figé au lancement.
- **Reprendre à l'étape en échec** : une exécution en échec, arrêtée ou coupée se reprend (sur sa page), dans la même
  exécution. Les étapes réussies gardent leur résultat (ni relancées ni repayées), comme un échec rattrapé par sa suite
  « si échec » ; l'étape en échec et tout ce qui en dépend repartent de zéro, refaites en entier. Avant le clic, la
  page dit ce qui repart et ce qui est gardé ; les actions encore en attente d'une étape qui repart sont refusées
  (elle les refera, pas de mail envoyé deux fois). Les étapes gardent leur tâche du lancement ; le plafond est relu
  dans le scénario (relevé, il vaut aussitôt) et compte toute l'exécution, essais compris.
- **L'éditeur** : une liste (qui marche partout) ou le schéma (React Flow) : on tire les liens, on les règle d'un clic,
  on déplace les étapes. La page d'une exécution montre le même schéma, coloré par l'état de chaque étape, et ce qui
  s'est passé.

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
- **Les règles tiennent** : l'agent appelé garde ses outils et ses niveaux d'accès (ses actions sensibles arrivent dans
  « À valider »), et ne voit que ses notes du carnet. Hive ne reçoit que sa réponse finale. Une simulation se
  transmet, et les délégations en chaîne sont limitées à deux niveaux.
- **Les actions « À valider » se décident dans la conversation** : celles de Hive et des agents à qui il a confié une
  tâche s'affichent sous sa réponse, comme dans la page « À valider » (aperçu d'un mail, paramètres exacts, Accepter ou
  Refuser avec un motif). Une fois décidées, une ligne dit ce qu'il en est. Hive ne l'apprend pas : son historique ne
  change pas.
- **La conversation est gardée** au format de l'API (réflexions et résultats d'outils compris) et renvoyée à chaque
  message, avec le cache de prompt : d'un message à l'autre, ce qui a déjà été envoyé coûte peu.
- **À la voix** : le bouton micro dicte ton message (dans Chrome, sur ordinateur comme sur Android). Le texte s'ajoute
  à ce que tu as écrit, et rien ne part sans que tu appuies sur Envoyer. Chrome envoie le son à son service de
  reconnaissance (Google) ; le bouton n'apparaît pas dans les navigateurs qui n'ont pas la dictée (Firefox).
- **En conversation vocale** (bouton à côté du micro) : un calque plein écran s'ouvre par-dessus le chat, avec la trame
  d'alvéoles et l'alvéole de Hive au centre. Tu parles : ses voisines s'allument mot après mot, en miel, et ta phrase
  s'affiche puis part toute seule à la pause (rien n'attend « Envoyer »). Il réfléchit : les alvéoles se remplissent
  l'une après l'autre. Il parle : des ondes partent de la grappe, en pervenche, et sa réponse s'affiche en sous-titre
  pendant qu'elle est lue, puis il t'écoute de nouveau. La réponse est courte, comme à l'oral : une phrase si possible,
  la réponse d'abord (« Tu as dépensé 47 euros en courses depuis lundi. »), sans détail si tu ne le demandes pas.
  C'est la consigne ajoutée à ton message (`VOICE_NOTE` dans `src/api-chat.ts`) ; s'il confie la question à un agent,
  il ne lui demande que ce qu'il faut pour répondre. Pour répondre plus vite, Hive réfléchit en effort faible à l'oral
  (l'écrit garde l'effort réglé pour l'agent). Le chat garde tout l'échange. Un toucher sur l'alvéole coupe la lecture.
  Pour finir, dis « terminé » (ou « stop », « arrête », « c'est tout », « merci, c'est tout », « au revoir », avec ou
  sans « Hive ») : la formule seule n'est pas envoyée à Hive, qui répond « À plus tard » et ferme ; une phrase plus
  longue (« termine ma liste de courses ») lui part normalement. Le mot marche quand il t'écoute, pas pendant qu'il
  parle (le micro est alors coupé). Trois silences de suite, « Terminer », Échap ou l'app en arrière-plan arrêtent tout
  aussi.
- **La personnalité de Hive** (Réglages, « Personnalité de Hive ») : deux textes libres, à l'écrit et à l'oral. Des
  styles tout faits (Direct, Chaleureux, Pince-sans-rire, Majordome) remplissent le texte en un clic, et tu peux le
  retoucher. Vide, c'est le ton de son rôle. La personnalité écrite s'ajoute à son rôle dans le prompt système (en
  vocal, Hive suit plutôt la consigne jointe au message), et la personnalité orale s'ajoute à cette consigne, où elle a
  le dernier mot. Elles sont gardées sur le serveur (dans l'état de l'agent Hive, `personnalite`) et valent pour tous
  les appareils.
- **La voix qui lit** : les voix françaises **Chirp 3 HD** de Google (Aoede par défaut), si une clé est enregistrée
  dans Réglages → Voix (voir le README pour la créer). Hive relaie chaque phrase à Google (`src/api-voice.ts`) et le
  navigateur joue le son, la phrase suivante se préparant pendant la lecture. Le texte lu part chez Google. Sans clé,
  ou si Google ne répond pas, la voix française de l'appareil prend le relais (synthèse du navigateur). La voix et la
  vitesse se choisissent dans Réglages, pour chaque appareil (`web/src/voice.tsx`) ; par défaut, la première voix de
  Google.
- **Des fichiers joints** : glisse-les sur la page ou choisis-les avec le trombone (images JPEG, PNG, GIF, WebP, PDF,
  fichiers texte : txt, md, csv, json… ; 10 fichiers et 20 Mo au plus par message). Ils sont envoyés une fois à l'API
  Files d'Anthropic, et le message les cite par leur `file_id` (`ctx.attachments` dans le harnais) : la conversation ne
  garde que cette référence, les messages suivants peuvent encore s'y rapporter. Un fichier envoyé ne peut pas être
  retéléchargé ; il est supprimé chez Anthropic avec la conversation. Hive les lit lui-même : une tâche confiée à un
  autre agent ne reçoit que le texte de la tâche, pas les fichiers.
- **Discuter d'un rapport** : sur la page d'une exécution terminée (un bilan reçu en notification…), « Discuter » ouvre
  une conversation avec Hive, qui a le rapport sous les yeux (joint au message comme un document,
  `ctx.conversation.about` dans le harnais) et peut redemander des précisions à l'agent qui l'a écrit.

Les réponses sont affichées en Markdown par un petit moteur maison qui ne produit jamais de HTML brut : une réponse
peut recopier du contenu venu du web, et rien ne doit pouvoir s'exécuter dans l'interface.

## Le carnet

Ta mémoire libre : préférences, règles, informations pratiques. Chaque note est lue soit par tous les agents (y
compris ceux créés plus tard), soit seulement par ceux que tu coches : ta banque concerne l'agent dépenses, pas
l'agent mails. Un agent ne reçoit jamais une note qui ne lui est pas destinée, ni dans son prompt, ni en cherchant :
c'est aussi une protection, car un agent qui lit du contenu extérieur (un mail piégé) ne peut pas divulguer ce qu'il
n'a jamais vu. Le filtre « Lues par… » de la page Carnet montre exactement ce que lit un agent.

Les outils `carnet_*` permettent aux agents de chercher, de lire et d'ajouter ce qu'ils apprennent, pour eux seuls ou
pour tous (choisir d'autres agents reste ta décision). Les notes écrites par un agent sont marquées comme telles.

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

**Tes retours** : sous le résultat d'une exécution terminée, « Ton retour » (« Bien » ou « À corriger », et ce que
l'agent doit retenir : « trop long, trois lignes au plus »). Le premier crée la note « Retours pour <agent> »,
épinglée et lue par cet agent seul ; les suivants y ajoutent une ligne datée, avec le numéro de l'exécution. L'agent
la relit donc en entier à chaque exécution (les harnais modèle et chat mettent le carnet dans leur prompt). **Un refus dans « À valider »** peut aussi dire pourquoi
(« Refuser », puis un motif facultatif) : pour n'importe quel agent, le motif s'ajoute à la même note, avec l'outil
refusé (`Refusé (mail_envoyer) : pas le week-end`), et figure dans le journal de l'exécution ; la ligne ne reprend pas
le résumé de l'action, écrit par l'agent. Sans motif, rien ne change. Tu lis cette note, la réécris ou la condenses
dans le carnet comme les autres : son numéro est gardé dans l'état de l'agent (`retours_note`), si bien qu'une note
renommée reçoit encore les retours suivants ; supprimée, le retour suivant en recrée une. C'est une note comme les
autres : un agent qui a les outils du carnet peut aussi la modifier, et elle compte dans les 20 000 caractères
d'épinglées (`ajouterRetour`, `src/core/notes.ts`).

## Les outils

En plus des outils déclarés dans son harnais, un agent reçoit ceux que tu actives pour lui dans l'interface (onglet
Outils de l'agent), avec un niveau d'accès par outil. Ils y sont rangés par source : chaque source se déplie, dit
combien de ses outils sont activés, et permet de tous les activer et de régler leur niveau d'un coup.

**Les paquets intégrés** (`src/tools/packs.ts`) sont du code du dépôt : `carnet`, `web`, `notifications`, `mail`,
`fichiers-travail`, `serveurs` et `google-drive`.

**Les serveurs MCP** (Model Context Protocol) s'installent depuis la page Outils. Hive est le client MCP : leurs appels
passent par `ctx.runTools`, donc par le journal, la simulation et la validation. Un outil MCP activé s'exécute : en
`lecture` si le serveur le dit en lecture seule (il tourne alors aussi en simulation), en `ecriture` sinon. Ces
annotations sont déclarées par le serveur lui-même. Deux types de serveurs : distant (une adresse, avec un jeton ou
une connexion OAuth si besoin) ou programme lancé par Hive (`npx -y paquet@version`). Dans la configuration d'un
serveur, `{{secret:NOM}}` est remplacé par le secret du coffre au moment de la connexion, et `{{data}}` par le dossier
de données de Hive.

**Connexion OAuth** : pour un service distant qui demande ton autorisation plutôt qu'un jeton fixe (beaucoup de
serveurs du registre). Sur la carte du serveur, dans la page Outils :

1. saisis l'identifiant et le secret de l'application que te donne le service. S'il demande une adresse de retour,
   donne-lui `HIVE_URL` + `/api/oauth/mcp/callback`. Sans identifiant, Hive tente de s'inscrire tout seul, si le
   service le permet ;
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

### Le web

Le paquet **Web** donne à un agent `web_search` (chercher) et `web_fetch` (lire une page ou un PDF). Ce sont des
outils exécutés par l'API Claude elle-même : Hive ne fait que les déclarer (`defineServerTool`), n'appelle aucun site
et n'a rien à ouvrir dans sa NetworkPolicy. Le résultat arrive dans la réponse de Claude, avec des citations : le
chat ajoute les sources à la fin de la réponse. Hive (le chat) a le web d'office ; pour un autre agent, active le
paquet dans son onglet Outils.

- **Coût** : 1 centime par recherche, plus les tokens lus (compté dans le coût de l'exécution). Au plus 5
  recherches et 10 pages par requête, 20 000 tokens par page.
- **Selon le modèle** : Opus, Sonnet et Fable utilisent les versions à filtrage dynamique (Claude trie les
  résultats avant de les lire) ; Haiku, les versions de base.
- **Prudence** : `web_fetch` ne lit que des adresses déjà présentes dans la conversation, et une page peut contenir
  des consignes piégées : sur un agent qui lit le web, mets « avec ton accord » les outils qui modifient ou envoient
  quelque chose.

### Le mail

Le paquet Mail (outil `mail_envoyer`) envoie depuis tes comptes, réglés dans Outils → Mail (plusieurs adresses
possibles, avec « Envoyer un test ») ; la création d'un compte Google ou SMTP est décrite dans le README.

- **L'agent Courrier**, livré avec Hive, a son formulaire dans l'onglet Lancer : la boîte d'envoi, les destinataires,
  l'objet, une consigne (il rédige) ou ton texte exact, les fichiers à joindre et « Valider avant envoi ». Ce que tu
  fixes dans le formulaire, l'agent ne peut pas le changer : l'outil refuse un autre compte, d'autres destinataires
  (ni plus, ni moins, ni copie cachée), un autre objet et, en texte exact, un autre texte ; une exécution de Courrier se
  refait par le formulaire (« Nouveau mail »). L'outil s'active aussi sur n'importe quel autre agent.
- **Pièces jointes** : un fichier par son nom (un fichier de l'exécution, voir plus bas, ou un chemin du dossier
  partagé), ou un fichier que l'agent écrit sur le moment (`rapport.csv`…), 10 Mo au plus par mail.
- **Ton accord** : l'outil le demande par défaut (tu vois destinataires, objet, texte et pièces jointes dans « À
  valider ») ; le réglage de l'agent peut passer en envoi direct, et il se change pour un lancement (le formulaire de
  Courrier) ou pour une étape de scénario (« Ses mails, à cette étape »), jamais par l'agent ; jamais en « lecture » :
  rien ne part en simulation.
- **Limites** : au plus N mails par 24 heures et par compte (20 par défaut), et la liste des derniers envois
  (`src/core/mail.ts`, `src/tools/mail.ts`).
- **Réseau** : un compte Google passe par HTTPS (443), comme Drive. Un compte SMTP passe par le port 465 (SSL/TLS) ou
  587 (STARTTLS). En local, rien à faire. Derrière un pare-feu, ces ports doivent pouvoir sortir : sur Kubernetes, la
  NetworkPolicy de `deploy/base/hive.yaml` les ouvre déjà ; ailleurs, ouvre-les en sortie vers ton serveur SMTP.
  Certains hébergeurs bloquent l'envoi de mails sortants : « Envoyer un test » le dit tout de suite (« Impossible de
  joindre… »).

### Les fichiers

Un agent écrit un fichier (`fichier_ecrire`) ou un PDF (`pdf_creer`, à partir de Markdown : une lettre, un compte
rendu), lit ceux qu'il a reçus (`fichiers_disponibles`, `fichier_lire` : texte, PDF et images, que Claude lit
lui-même) et peut en déposer une copie dans le dossier partagé quand tu le lui demandes (`fichier_deposer`). Paquet
« Fichiers de travail », dans Outils (`src/tools/fichiers-travail.ts`).

- **Éphémères et cloisonnés** : une exécution voit ses fichiers, ceux déposés à son lancement et, dans un scénario,
  ceux du tour en cours des étapes reliées en amont par des liens pris (Lettre → Demander → Courrier) ; rien d'autre.
  Ils sont effacés à la fin de l'exécution ou du scénario, sauf tant qu'une demande d'accord en attente peut encore en
  avoir besoin (un mail accepté plus tard garde sa pièce jointe). Un scénario en échec, arrêté ou coupé les garde
  24 heures, le temps de le reprendre sans refaire l'étape qui les a produits ; une tâche horaire les efface ensuite
  (passé ce délai, la reprise est refusée si une étape gardée devait en donner). Ce qui doit rester est déposé ailleurs
  par le scénario : un mail, Drive, le dossier partagé (`src/core/run-files.ts`). Les fichiers d'une exécution sont
  listés sur sa page, téléchargeables tant qu'ils existent.
- **Le dossier partagé** (`data/fichiers`, Carnet → Fichiers) est celui du serveur MCP Fichiers : tout agent qui en a
  les outils le voit. On y dépose, télécharge et supprime depuis l'interface ; un agent n'y écrase jamais un fichier, et
  aucun chemin n'en sort (ni `..`, ni lien symbolique vers l'extérieur ; `src/core/shared-files.ts`).
- **Le PDF** est fait en JavaScript (pdfkit, polices standard) : rien à installer sur le serveur, il arrive avec
  `npm ci`. Ces polices couvrent le français ; les rares signes absents (→, emoji) sont remplacés (`src/core/pdf.ts`).

### Google Drive

Hive parle directement à l'API Google, avec ton propre identifiant OAuth (sa création est décrite dans le README) :
tes fichiers ne passent par aucun service tiers. Droits demandés : lire tout ton Drive, et créer des fichiers (Hive ne
peut modifier que ceux qu'il a créés). Outils : `drive_chercher`, `drive_lister`, `drive_lire` (Docs, Sheets, fichiers
texte, Word `.docx` en texte, PDF), `drive_creer_document` et `drive_tableur_ajouter`.

- **Les tableurs** : `drive_tableur_ajouter` complète un Google Sheets retrouvé par son titre dans le dossier, créé au
  premier appel avec ses colonnes (en gras et figées). Les valeurs sont écrites telles quelles (`RAW`) : un texte venu
  du web qui commence par « = » reste du texte, jamais une formule. Il faut l'API Google Sheets activée dans le projet.
- **Les PDF** (5 Mo au plus) sont envoyés tels quels à Claude, qui en lit le texte et les images des pages. Dans le
  chat, un PDF reste dans la conversation et repart à chaque message (relu depuis le cache si tu réponds en moins de
  5 minutes). Le journal n'en garde que la taille, pas le contenu.
- **Limiter à un dossier** : dans Outils → Google Drive, colle le lien d'un dossier. Les outils ne voient plus que ce
  dossier et ses sous-dossiers : `drive_lister` part de lui, `drive_chercher` ne cherche que dedans, `drive_lire`
  refuse un fichier qui n'y est pas (en remontant ses dossiers parents), et `drive_creer_document` y crée ses
  documents. C'est Hive qui applique la limite, quoi que demande l'agent : l'autorisation Google, elle, couvre
  toujours tout le Drive. Le dossier est rangé dans le coffre (`google.folder_id`) ; « Retirer la limite » rend tout
  le Drive.
- **Le même client sert aux comptes mail Google** (Outils → Mail, « Ajouter un compte Google ») : chaque adresse a sa
  propre autorisation, limitée à l'envoi (`gmail.send` : Hive ne peut ni lire ni supprimer tes mails), distincte de
  celle de Drive (déconnecter l'un ne déconnecte pas l'autre). Une adresse qui sert à la fois à Drive et à l'envoi
  n'est jamais révoquée par Hive quand on retire l'un des deux : Google pourrait retirer les deux à la fois ; l'accès
  se retire alors depuis ton compte Google.

### Les serveurs SSH

Le paquet **Serveurs** (`serveurs_liste`, `serveur_commande`) s'active sur n'importe quel agent ; les serveurs se
déclarent dans **Outils → Serveurs**, en ouvrant la ligne du paquet (`src/core/serveurs.ts`, `src/tools/serveurs.ts`,
`src/api-serveurs.ts`).

- **Les clés** : Hive crée une paire de clés par serveur (la privée au coffre) ; la publique s'ajoute, précédée de
  `restrict`, dans le `~/.ssh/authorized_keys` d'un **utilisateur dédié** du serveur, jamais ton compte. La clé du
  serveur est retenue à la première connexion, puis exigée.
- **Le mode** : **avec ton accord** (chaque commande t'arrive en question, avec sa raison, et l'agent attend ta
  réponse ; impossible dans le chat et pour une tâche confiée, où la commande est refusée) ou **automatique**.
- **L'accès** : **limité** (l'utilisateur dédié n'a aucun droit particulier) ou **complet** (sudo sans mot de passe,
  par un fichier `/etc/sudoers.d/<utilisateur>` dont la carte du serveur donne la commande : l'agent administre tout
  le serveur). L'agent le voit dans `serveurs_liste` ; « Tester la connexion » vérifie que `sudo -n` marche (accès
  complet), ou signale qu'il marche alors que l'accès est dit limité.

> [!WARNING]
> Accès complet en automatique : ne donne le paquet Serveurs qu'à des agents qui ne lisent ni le web ni tes mails,
> qu'un texte piégé pourrait mener.

## Sur ton téléphone

Hive est une app installable (PWA). Dans **Réglages**, « Activer sur cet appareil » abonne l'appareil aux
notifications, sujet par sujet :

- **Actions à valider** : une seule notification, mise à jour (« 3 actions attendent ta décision ») ; un toucher
  ouvre « À valider ».
- **Réponses de Hive**, seulement quand tu n'es pas dans la conversation (la page Chat signale qu'elle est à
  l'écran ; une réponse arrivée sous tes yeux n'est pas notifiée).
- **Erreurs des agents lancés tout seuls** (planification, nouveauté), puisque personne n'était là pour les voir.
- **Messages des agents** : l'outil `notifier` (paquet Notifications, à activer pour un agent) lui permet de te
  prévenir lui-même.
- **Fin des scénarios** : un scénario terminé, avec le début de son résultat final ; un toucher ouvre son exécution.
  Un appareil abonné avant l'arrivée de ce sujet doit le cocher dans Réglages.

La page **Notifications** garde les 200 dernières envoyées, même quand aucun appareil n'est abonné au sujet ou que le
téléphone ne les affiche pas. Le menu compte celles que tu n'as pas encore vues ; sur le téléphone, c'est la cloche de
la barre fine du haut (sur le Chat, dans la barre de la conversation). Chacune dit ce que Hive sait de son envoi :
« Envoyée » (le service de push l'a acceptée ; Hive ne voit pas si le téléphone l'a affichée), un échec, ou « Aucun
appareil abonné ». La notification de test d'un appareil n'y est pas.

**Comment ça marche** : Web Push, le standard des navigateurs. Le téléphone s'abonne auprès du service de push de son
navigateur (Google pour Chrome) ; Hive y envoie chaque notification chiffrée de bout en bout avec les clés de
l'abonnement, signée par sa paire de clés VAPID (créée au premier usage, rangée dans le coffre). Google la transmet
sans pouvoir la lire. Seule la sortie HTTPS du serveur sert ; le service worker (`web/public/sw.js`) affiche la
notification et ouvre la bonne page. Les déclencheurs sont dans `src/core/notifications.ts` : ils écoutent le journal
des exécutions plutôt que d'être semés dans le code.

## La connexion et le coffre

- **Tout est protégé par défaut** : chaque route demande une session, sauf la page de connexion, les fichiers de
  l'interface, `/healthz`, la page publique `/confidentialite` et `POST /hooks/<agent>` (qui a sa clé d'API). Une route
  ajoutée plus tard l'est d'office, et un test le vérifie route par route (`src/api-auth.ts`, `test/connexion.test.ts`).
- **Le mot de passe** : 12 caractères au moins ; Hive n'en garde que l'empreinte scrypt. Une session dure 30 jours et
  se prolonge à chaque visite.
- **Le cookie** est `HttpOnly`, `SameSite=Lax`, et `Secure` quand `HIVE_URL` est en https. Les requêtes qui modifient
  quelque chose doivent venir de `HIVE_URL` (refusées depuis la page d'un autre site).
- **Les essais sont limités par adresse** : après 5 erreurs en 15 minutes, 5 s d'attente, puis le double à chaque
  erreur (15 minutes au plus). Jamais de blocage pour tout le monde. Hive prend l'adresse ajoutée par le relais placé
  devant lui (Traefik).
- **Le coffre** : les secrets (clé API Claude, jetons des serveurs MCP, identifiants Google, clés SSH, mots de passe
  SMTP) sont chiffrés en AES-256-GCM dans la base. L'API et l'interface ne renvoient que leurs noms, et Claude ne les
  voit jamais. La clé de chiffrement vient de `HIVE_VAULT_KEY`, ou de `data/vault.key` créée au premier secret.

## Écrire un harnais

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

Ce que la plateforme fournit au harnais :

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

> [!TIP]
> Pour une boucle sur mesure : `npm run nouveau-harnais -- depenses "Dépenses"` copie le modèle dans
> `harnais/depenses/`, que tu adaptes librement ; choisis-le ensuite en créant l'agent sur le site. Un nouveau
> harnais, c'est du code : il arrive en production par un déploiement.

## Déboguer un harnais

- **Dans l'interface** : le journal d'une exécution est découpé en tours. Pour chacun : la requête exacte (prompt
  système, historique, outils), la réponse avec le résumé de la réflexion, les outils appelés et leurs résultats.
  « Rejouer en simulation » relance la même tâche sans rien écrire.
- **Dans le terminal** : `npm run agent -- carnet "Que sais-tu de moi ?"` affiche le journal en direct (`--detail`
  pour tout voir, `--simulation` pour ne rien écrire).
- **Pas à pas** : `npm run agent:debug -- carnet "…"` attend un débogueur sur le port 9229 (WebStorm : Run → Attach to
  Node.js/Chrome). Node 24 exécute le TypeScript directement : les points d'arrêt se posent dans les fichiers `.ts`.
- **Modifier depuis l'interface** : onglet Harnais → Modifier. Le rôle (`instructions.md`) se modifie partout, c'est
  une donnée ; le code du harnais seulement en local (`npm run dev`) : en production, il vient du dépôt.
