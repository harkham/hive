# Hive

Plateforme d'agents IA auto-hébergée (destinée à nipoji, à terme sur hive.fabienjegu.fr). Chaque agent a un rôle, des outils, un déclencheur,
une mémoire (le carnet), et son harnais est un fichier TypeScript lisible, modifiable et débogable.

## Démarrer en local

```bash
cp .env.example .env      # puis colle ta clé ANTHROPIC_API_KEY
npm install
npm run dev               # interface : http://localhost:5173 (API sur le port 3000)
```

## Comment c'est organisé

```
agents/
  _modele/            modèle copié par « npm run nouvel-agent »
  carnet/
    agent.ts          le harnais : outils + boucle run(ctx) qui parle à Claude. C'est ton code, modifie-le.
    instructions.md   le rôle de l'agent (relu à chaque exécution)
src/
  sdk.ts              ce qu'un agent importe : defineAgent, defineTool, textOf, z
  tools/              les outils réutilisables (carnet.ts ; demain : actual.ts, mail.ts, notify.ts…)
  core/               la plateforme : exécution, journal, carnet, état, validations, planification, base SQLite
  api.ts, server.ts   l'API Fastify (sert aussi web/dist en production)
  cli.ts              lancer un agent depuis le terminal
web/                  l'interface React (Vite)
test/                 tests du harnais avec un faux Claude (aucun appel facturé)
data/                 la base SQLite (non versionnée)
```

Ce que la plateforme fournit à un harnais (`ctx`) : `ctx.claude(params)` (appel enregistré dans le journal),
`ctx.toolDefinitions()`, `ctx.runTools(content)`, `ctx.notes` (le carnet), `ctx.state` (état clé/valeur),
`ctx.log()`, `ctx.task`, `ctx.settings`, `ctx.signal` (bouton « Arrêter »).

### Niveaux d'accès des outils

| access | Exécution normale | En simulation |
|---|---|---|
| `lecture` | exécuté | exécuté |
| `ecriture` | exécuté | pas exécuté, Claude reçoit « [simulation] » |
| `validation` | mis en attente dans « À valider », exécuté si tu acceptes | pas exécuté |

### Le carnet

Notes libres que tu écris dans l'interface. Portée « Tous les agents » ou un agent précis. Le harnais modèle
les met dans le prompt système ; les outils `carnet_*` permettent aux agents de chercher et d'écrire.

## Créer un agent

```bash
npm run nouvel-agent -- depenses "Dépenses" "Catégorise les transactions du budget"
```

Puis écris `agents/depenses/instructions.md`, choisis les outils dans `agent.ts`, et teste :

```bash
npm run agent -- depenses --simulation "une tâche de test"
```

## Déboguer un harnais

- **Dans l'interface** : chaque exécution montre la requête exacte envoyée à Claude (prompt système, historique,
  outils), la réponse (avec le résumé de la réflexion), les appels d'outils et leurs résultats, les tokens et le coût.
  « Rejouer en simulation » relance la même tâche sans écriture.
- **Dans le terminal** : `npm run agent -- carnet "…"` affiche le journal en direct (`--detail` pour tout voir).
- **Pas à pas** : `npm run agent:debug -- carnet "…"` attend un débogueur sur le port 9229
  (WebStorm : Run → Attach to Node.js/Chrome). Node 24 exécute le TypeScript directement : les points d'arrêt
  se posent dans les fichiers `.ts`.
- **Modifier depuis l'interface** : onglet « Harnais » → Modifier (seulement en local, avec `npm run dev`).

## Commandes

| Commande | Rôle |
|---|---|
| `npm run dev` | serveur (redémarre quand le code change) + interface |
| `npm run agent -- <id> [--simulation] [--detail] "tâche"` | lancer un agent dans le terminal |
| `npm run agent:debug -- <id> "tâche"` | idem, en attendant le débogueur |
| `npm run nouvel-agent -- <id> "Nom" ["description"]` | créer un agent depuis le modèle |
| `npm test` | tests (faux Claude, rien de facturé) |
| `npm run typecheck` | vérification des types (serveur + interface) |
| `npm run build` | construire l'interface (web/dist) |
