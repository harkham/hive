# Les agents et leurs harnais

[← Le README](../README.md) · [Agents](agents.md) · [Scénarios](scenarios.md) · [Chat](chat.md) · [Carnet](carnet.md) · [Outils](outils.md) · [Développement](developpement.md) · [Exploitation](exploitation.md)

Un agent, dans Hive, c'est un rôle, des outils, un déclencheur et une mémoire. La boucle qui le fait travailler (son
harnais) est un fichier TypeScript du dépôt ; l'agent lui-même est une donnée, créée et modifiée depuis le site.

<p align="center">
  <img src="agents.jpg" alt="La page Agents : chaque agent, sa dernière exécution, la prochaine et son modèle." width="900">
</p>

## Le principe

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

<p align="center">
  <img src="journal.jpg" alt="Le journal d'une exécution, tour par tour : la requête envoyée à Claude, sa réponse, les outils appelés, les tokens." width="900">
</p>

## Un harnais, c'est du code ; un agent, des données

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
## Ce qu'un agent sait faire d'autre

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
  passer sans elle ([deploy/README.md](../deploy/README.md)).
- **Au premier démarrage** (`data/agents` absent), les agents livrés avec Hive (`agents/` du dépôt : Hive, Carnet et
  Courrier) y sont copiés, avec les outils qu'ils déclarent. Une nouvelle version qui en apporte un l'ajoute une fois
  ; ensuite, ce sont des agents comme les autres (un agent livré supprimé ne revient pas : la liste de ceux déjà
  proposés est dans `data/agents/.agents-livres.json`).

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

<p align="center">
  <img src="agent-outils.jpg" alt="L'onglet Outils d'un agent : ses outils par source, chacun avec son niveau d'accès." width="900">
</p>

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
