<p align="center">
  <img src="web/public/icons/icon-192.png" width="84" alt="">
</p>

<h1 align="center">Hive</h1>

<p align="center">
  <strong>Ta plateforme d'agents Claude, sur ton serveur.</strong><br>
  Un assistant au clavier et à la voix, des agents qui travaillent seuls, des scénarios, et Claude Code sur tes dépôts.
</p>

<p align="center">
  <a href="#ce-que-fait-hive">Fonctions</a> ·
  <a href="#larchitecture">Architecture</a> ·
  <a href="#démarrer">Démarrer</a> ·
  <a href="#la-documentation">Documentation</a> ·
  <a href="#organisation-du-code">Code</a>
</p>

<p align="center">
  <img src="docs/chat.jpg" alt="Le chat : Hive répond avec le web, confie le budget à l'agent Dépenses, et fait écrire un mail à Courrier, qui attend ton accord sous la réponse." width="900">
</p>

Hive fait travailler des agents Claude pour toi, sur une machine que tu contrôles. Tu lui parles dans un chat, à
l'écrit ou à voix haute ; il répond lui-même ou confie le travail à tes agents : le budget, les mails, la veille, les
candidatures, le code. Chaque agent a son rôle, ses outils, son horaire et ce que tu lui as appris. Ce qui sort de
chez toi (un mail, un fichier, une commande sur un serveur) peut attendre ton accord, depuis ton téléphone.

Tout tourne dans un seul processus Node avec une base SQLite : pas de file de messages, pas de base à administrer,
pas de service tiers entre toi et l'API Claude. Et rien n'est opaque : la boucle qui fait travailler un agent est un
fichier TypeScript du dépôt, et chaque exécution garde la requête exacte envoyée à Claude, sa réponse, les outils
appelés et ce qu'elle a coûté.

## Ce que fait Hive

### Un assistant, au clavier et à la voix

La page Chat parle à **Hive**, l'agent principal. Il cherche sur le web, lit ton carnet, et confie le reste à tes
agents, plusieurs à la fois s'il le faut, avant de faire la synthèse. Sa réponse s'affiche pendant qu'elle s'écrit, et
les actions qui attendent ton accord (un mail à envoyer…) se décident sous la réponse.

En **conversation vocale**, tu parles et Hive répond à voix haute, en une phrase, avec les voix françaises Chirp 3 HD
de Google (ou la voix de l'appareil, sans clé). Hive s'installe sur ton téléphone comme une app (PWA) et te prévient par notification quand une action
attend ta décision, quand un scénario a fini ou quand un agent a quelque chose à te dire.

<p align="center">
  <img src="docs/telephone.jpg" alt="Sur un téléphone : le chat, une action à valider, la conversation vocale." width="900">
</p>

→ [Le chat, la voix et le téléphone](docs/chat.md)

### Des agents que tu crées depuis le site

Un nom, une description, un rôle, et l'agent est prêt, sans redémarrage ni déploiement. Il se lance à la main, à
heure fixe, **seulement s'il y a du nouveau** (Hive vérifie lui-même, sans appeler Claude), par un webhook, ou quand
Hive lui confie une tâche. Un plafond de dépenses par mois l'arrête s'il coûte trop. S'il lui manque une information,
il te pose la question ; s'il n'a pas pu faire sa tâche, il le dit, et l'exécution finit en erreur.

<table>
  <tr>
    <td width="50%"><img src="docs/agents.jpg" alt="La page Agents"></td>
    <td width="50%"><img src="docs/agent-outils.jpg" alt="L'onglet Outils d'un agent"></td>
  </tr>
  <tr>
    <td><b>Les agents</b> : ce qu'ils ont fait, ce qu'ils feront, avec quel modèle.</td>
    <td><b>Ses outils</b> : activés source par source, avec un niveau d'accès pour chacun.</td>
  </tr>
</table>

→ [Les agents et leurs harnais](docs/agents.md)

### Des scénarios, composés sur un schéma

Un scénario enchaîne des agents vers un but : « chaque matin, trouve les offres qui me correspondent, écris une
lettre pour chacune, fais-la relire, prépare l'envoi ». Une étape peut choisir sa suite (« Des offres », « Rien de
nouveau »), tourner une fois par élément d'une liste, renvoyer le travail à l'étape d'avant, ou te poser une question
dont la réponse décide de la suite. Une exécution ratée se reprend à l'étape en échec, sans repayer ce qui a réussi.

<p align="center">
  <img src="docs/scenario.jpg" alt="L'exécution d'un scénario : chaque étape colorée par son état, avec les sorties choisies." width="900">
</p>

→ [Les scénarios](docs/scenarios.md)

### Claude Code sur tes dépôts, avec ton abonnement

La page Développement connecte un dépôt GitHub et lui donne un tableau de tickets. « Traiter… » les confie à Claude
Code, en mode headless, avec ton abonnement Claude (Pro, Max…) plutôt qu'avec la clé d'API : une branche et une pull
request par ticket, une question quand il bloque, et la vérification du projet (tests, types) lancée par Hive après
chaque travail. Au choix, Hive fusionne et déploie lui-même. Il surveille la réserve de ton abonnement et s'arrête au
seuil que tu fixes. Sur le serveur, Claude Code tourne dans son propre conteneur, sans accès à la base ni au coffre.

<p align="center">
  <img src="docs/developpement.jpg" alt="Le tableau de tickets d'un projet : à faire, en cours, bloqué, à valider, fini." width="900">
</p>

→ [Le développement avec Claude Code](docs/developpement.md)

### Une mémoire que tu écris, des outils à brancher

**Le carnet** est ta mémoire : des notes libres, lues par tous les agents ou seulement par ceux que tu choisis. Les
notes épinglées sont relues en entier à chaque exécution, les autres sur demande. Tes retours sur une exécution
(« trop long, trois lignes au plus ») s'y ajoutent, et l'agent les relit la fois suivante.

**Les outils** viennent de paquets intégrés (le web, les mails par Gmail ou SMTP, Google Drive et Sheets, des
fichiers et des PDF, des serveurs en SSH) et de serveurs **MCP** : une sélection vérifiée, et tout le registre officiel
(plus de 70 000 serveurs) à chercher et trier par popularité, avec l'éditeur tel que le registre l'a vérifié.

<table>
  <tr>
    <td width="50%"><img src="docs/carnet.jpg" alt="Le carnet"></td>
    <td width="50%"><img src="docs/outils.jpg" alt="La page Outils et le catalogue MCP"></td>
  </tr>
  <tr>
    <td><b>Le carnet</b> : épinglées lues en entier, les autres par leur titre.</td>
    <td><b>Le catalogue</b> : la sélection vérifiée, puis tout le registre MCP.</td>
  </tr>
</table>

→ [Le carnet](docs/carnet.md) · [Les outils](docs/outils.md)

### Tu gardes la main

- **Un niveau d'accès par outil** : `lecture` (toujours exécuté), `ecriture` (sauf en simulation), ou **avec ton
  accord** : l'action attend dans « À valider », avec ce qu'elle fera exactement, et ne part que si tu acceptes.
- **La simulation** : une exécution « pour voir », où rien n'est écrit ni envoyé.
- **Le journal** : chaque tour de chaque exécution, la requête envoyée à Claude, sa réponse, les outils appelés, les
  tokens (et ceux relus depuis le cache) et le coût. Les dépenses du mois sont suivies agent par agent.
- **Le coffre** : les secrets (clés, jetons, mots de passe) sont chiffrés en AES-256-GCM ; ni l'interface ni Claude
  ne voient jamais leur valeur.
- **Le cloisonnement** : un agent ne lit que les notes qui lui sont destinées, et les fichiers d'une exécution ne
  sont visibles que d'elle et des étapes qui la suivent.
- **La sauvegarde** : chaque nuit, chiffrée, dans un dossier de ton Google Drive.

<p align="center">
  <img src="docs/journal.jpg" alt="Le journal d'une exécution, tour par tour : la requête envoyée à Claude, sa réponse, les outils appelés, les tokens." width="900">
</p>

→ [Exploitation : connexion, coffre, sauvegarde](docs/exploitation.md)

## L'architecture

```mermaid
flowchart LR
    subgraph appareils["Tes appareils"]
        UI["<b>Interface</b><br/>React · PWA<br/>clavier et voix"]
    end

    subgraph hive["Hive · un processus Node 24"]
        API["<b>Fastify</b><br/>API, connexion,<br/>webhooks"]
        DECL["<b>Déclencheurs</b><br/>chat · horaire · nouveauté<br/>scénarios · webhook"]
        RUN["<b>Exécution</b><br/>le harnais de l'agent<br/>harnais/…/harnais.ts"]
        OUT["<b>Outils</b><br/>niveaux d'accès,<br/>simulation, « À valider »"]
        DB[("<b>SQLite</b><br/>journal · carnet<br/>conversations · coffre")]
    end

    subgraph dehors["Services"]
        CLAUDE(("<b>API Claude</b><br/>web, fichiers"))
        MCP["Serveurs MCP"]
        GOOGLE["Google<br/>Drive · Gmail · voix"]
        PUSH["Web Push"]
    end

    CC["<b>Claude Code</b><br/>son conteneur,<br/>ton abonnement"]

    UI <--> API
    API --> DECL --> RUN
    RUN <--> CLAUDE
    RUN --> OUT
    OUT --> MCP
    OUT --> GOOGLE
    RUN --- DB
    OUT --- DB
    API --> PUSH --> UI
    RUN -- "tickets" --> CC
    CC -- "outils de Hive<br/>(pont MCP)" --> OUT
```

- **Un harnais, c'est du code ; un agent, des données.** La boucle qui parle à Claude (`harnais/<id>/harnais.ts`) est
  versionnée dans le dépôt, lisible et modifiable, et se suit pas à pas au débogueur. Un agent (`data/agents/<id>/` :
  `agent.json` et `instructions.md`) choisit son harnais, et se crée depuis le site. Trois harnais sont livrés : le
  modèle (la boucle standard), le chat, et Claude Code.
- **Tout passe par `ctx.runTools`** : les outils intégrés, ceux des serveurs MCP, et même ceux que Claude Code appelle
  par le pont MCP. Les niveaux d'accès, la simulation, la mise en attente et le journal s'appliquent donc partout de
  la même façon.
- **Le journal est la source de vérité** : les notifications et l'avancement affiché pendant le travail le lisent,
  plutôt que d'être semés dans le code.

Le cœur d'un harnais, en version simplifiée :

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

**La pile** : Node 24 (TypeScript exécuté directement, sans compilation), Fastify, SQLite intégré à Node
(`node:sqlite`), le SDK Anthropic, le SDK MCP, Zod, croner ; React, Vite et React Flow pour l'interface. En production,
une image Docker sur Kubernetes (k3s), avec Claude Code dans un second conteneur du même pod.

## Démarrer

Il faut Node 24 et une clé d'API Claude.

```bash
git clone https://github.com/harkham/hive.git && cd hive
npm ci
npm run dev
```

L'interface s'ouvre sur http://localhost:5173 (l'API tourne sur le port 3000). La première fois, elle demande de
choisir un mot de passe, avec le code de première connexion écrit dans le terminal. Colle ensuite ta clé d'API dans
**Réglages** : elle est vérifiée par un appel gratuit, puis chiffrée dans le coffre (tu peux aussi la mettre dans
`.env`, voir `.env.example`).

Trois agents sont livrés : **Hive**, l'agent du chat ; **Carnet**, qui range ta mémoire et répond à partir de ce
que tu y as noté ; **Courrier**, qui écrit et envoie tes mails. Pour en ajouter : **Nouvel agent**, sur la page Agents.

> [!TIP]
> Pour regarder l'interface sans clé ni données : `npm run apercu` démarre Hive sur un dossier jetable, mot de passe
> `apercu-de-hive`.

**Sur un serveur** : [deploy/README.md](deploy/README.md) décrit le déploiement sur Kubernetes (k3s), le conteneur de
Claude Code et ce qu'il faut ouvrir sur le réseau.

## La documentation

| Guide | Ce qu'il couvre |
|---|---|
| [Les agents et leurs harnais](docs/agents.md) | harnais et agents, déclencheurs, plafond, questions, webhook, `ctx`, niveaux d'accès, débogage |
| [Les scénarios](docs/scenarios.md) | étapes, liens, sorties nommées, boucles, « pour chaque », garde-fous, reprise |
| [Le chat, la voix et le téléphone](docs/chat.md) | délégation, conversation vocale, personnalité, fichiers joints, notifications push |
| [Le carnet](docs/carnet.md) | visibilité des notes, épinglées, tes retours, cache de prompt |
| [Les outils](docs/outils.md) | paquets intégrés, serveurs MCP et OAuth, catalogue, web, mails, fichiers, Google Drive |
| [Le développement avec Claude Code](docs/developpement.md) | projets, tickets, fusion, vérification, déploiement, réserve, serveurs SSH, GitHub |
| [Exploitation](docs/exploitation.md) | connexion, coffre, sauvegarde et restauration, variables d'environnement |
| [Déployer sur Kubernetes](deploy/README.md) | k3s, image, Secret, NetworkPolicy, conteneur Claude Code |

## Commandes

| Commande | Rôle |
|---|---|
| `npm run dev` | API (redémarre quand le code change) et interface |
| `npm run apercu` | l'interface sur des données jetables, mot de passe déjà posé : pour regarder le rendu |
| `npm run agent -- <id> [--simulation] [--detail] "tâche"` | lancer un agent dans le terminal |
| `npm run agent:debug -- <id> "tâche"` | la même chose, en attendant le débogueur (port 9229) |
| `npm run nouveau-harnais -- <id> "Nom"` | créer un harnais sur mesure à partir du modèle (les agents se créent sur le site) |
| `npm test` | les tests, avec un faux Claude : rien n'est facturé |
| `npm run typecheck` | vérifier les types (serveur et interface) |
| `npm run build` | construire l'interface (`web/dist`), servie par l'API en production |
| `npm start` | lancer le serveur de production |
| `npm run mot-de-passe-oublie` | effacer le mot de passe de Hive et fermer les sessions |

## Organisation du code

```
harnais/
  modele/             la boucle standard (et le rôle proposé à un nouvel agent)
  chat/               la boucle du chat principal
  claude-code/        confie la tâche à Claude Code (headless, abonnement), sur le dépôt de l'agent
agents/               les agents livrés (Hive, Carnet, Courrier), copiés dans data/agents au premier démarrage
src/
  sdk.ts              ce qu'un harnais importe : defineHarness, defineTool, defineServerTool, textOf, z
  tools/              les paquets d'outils intégrés (carnet, web, notifier, mail, fichiers-travail, serveurs,
                      google-drive) et leur liste (packs.ts), et les autres agents comme outils (agents.ts)
  core/
    runner.ts         lance une exécution et prépare le contexte ctx
    tools.ts          niveaux d'accès, simulation, mise en attente
    journal.ts        le journal des exécutions
    notes.ts, state.ts, approvals.ts, questions.ts, settings.ts, scheduler.ts, watch.ts, budget.ts
    scenario-graph.ts la forme d'un scénario (étapes, liens) et les règles du graphe, en fonctions pures
    scenarios.ts      les scénarios, et le moteur qui lance leurs étapes
    conversations.ts  les conversations du chat
    mail.ts           l'envoi de mails : comptes SMTP ou Google (API Gmail), pièces jointes, limite par jour
    run-files.ts      les fichiers d'une exécution : cloisonnés, passés d'une étape à l'autre, effacés à la fin
    shared-files.ts   le dossier partagé (data/fichiers), aux chemins confinés
    pdf.ts, docx.ts   un PDF à partir de Markdown ; le texte d'un .docx
    claude-code.ts    l'abonnement Claude Code : token, seuil, niveau de la semaine et de la session
    espaces.ts        les espaces de travail de Claude Code : une branche par exécution, git sûr
    projets.ts        les projets : connecter un dépôt (clone + agent), leur liste
    tickets.ts        le tableau de tickets d'un projet
    verification.ts, deploiement.ts, publication.ts  après le travail : vérifier, publier, déployer
    github.ts         le jeton GitHub, les dépôts, les pull requests
    serveurs.ts       les serveurs SSH : clés, clé du serveur retenue, exécution d'une commande
    pont-mcp.ts       le pont MCP par lequel Claude Code appelle les outils de Hive
    lanceur.ts        lancer Claude Code : directement, ou par le lanceur de son conteneur (serveur)
    push.ts, notifications.ts  l'envoi des notifications et quand les envoyer
    vault.ts          le coffre
    backup.ts         la sauvegarde chiffrée vers Google Drive
    auth.ts           la connexion : mot de passe, sessions, essais limités
    mcp.ts, mcp-oauth.ts  le client MCP et ses connexions OAuth
    catalog.ts        la sélection vérifiée
    mcp-registry.ts   l'index local du registre et la popularité
    registry.ts       les harnais et les agents : chargement, création, modification, suppression
    toolsources.ts    les outils effectifs d'un agent
    db.ts             la base SQLite et ses migrations
  app.ts              le serveur web (la connexion devant tout, src/api-auth.ts), écouté par server.ts
  api.ts, api-*.ts    les routes : chat, voix, outils, push, webhooks, scénarios, mail, fichiers, développement
  server.ts, cli.ts   le serveur, et le lancement d'un agent dans le terminal
web/                  l'interface (React, Vite) ; public/ : manifeste, service worker et icônes de l'app
deploy/               l'image, les manifestes Kubernetes et le conteneur de Claude Code
test/                 les tests (faux Claude, vrai serveur MCP local, Google et registre simulés)
docs/                 les guides, et les captures de ce README
```

## État du projet

Hive tourne sur un serveur personnel (k3s, derrière une authentification). Ce qui reste à faire ou à vérifier en
conditions réelles est listé dans [TODO.md](TODO.md).

Identité visuelle inspirée de [Sillage](https://marlburrow.github.io/sillage/). Les captures montrent des données
de démonstration, toutes inventées.
