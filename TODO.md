# À faire

État au 1er décembre 2026 : la plateforme tourne en local, avec un agent de démonstration (`carnet`), un coffre
pour les secrets, des outils extensibles (paquets intégrés + serveurs MCP, catalogue) et Google Drive.
Tests : `npm test` (10 tests : faux Claude, vrai serveur MCP local, Google simulé, registre simulé) et
`npm run typecheck` passent. Le catalogue permet de parcourir tout le registre officiel MCP, trié par popularité.

## Pas encore vérifié

- [ ] **Aucun vrai appel à Claude pour l'instant** (pas de clé API sur le Mac au moment de l'écriture). Saisir la clé
      dans Réglages (le refus d'une fausse clé par l'API est vérifié), lancer `npm run agent -- carnet "Que sais-tu de moi ?"` et vérifier que l'API accepte les paramètres du harnais
      modèle : `thinking: { type: 'adaptive', display: 'summarized' }`, `output_config.effort`, et la bascule vers un
      modèle de secours si Claude refuse (`betas: ['server-side-fallback-2026-07-01']` + `fallbacks: 'default'`).
      Si un paramètre est refusé, corriger `agents/_modele/agent.ts` et `agents/carnet/agent.ts`.
- [ ] Tester une demande « à valider » de bout en bout avec le vrai modèle (ex. « range le carnet » avec un doublon).
- [ ] Interface vérifiée seulement sur des captures (Chrome sans interface, 500 px de large minimum) : regarder sur
      un vrai téléphone.
- [ ] Tarifs de `src/core/cost.ts` : estimation à recouper avec la facture sur platform.claude.com.
- [ ] **Google Drive avec un vrai compte** : testé seulement avec l'API Google simulée (et la redirection OAuth vérifiée
      jusqu'à Google). Créer l'ID client OAuth, connecter, puis essayer `drive_chercher`, `drive_lire` sur un Doc et
      un Sheet, et `drive_creer_document`.
- [ ] Serveurs MCP vérifiés : un serveur local de test, le serveur de démonstration officiel via `npx` (16 outils),
      et GitHub sans jeton (erreur propre). Pas encore essayé : GitHub avec un jeton, Actual Budget sur ton serveur.

## Déploiement sur nipoji (hive.fabienjegu.fr)

Rien n'est écrit pour l'instant. À faire sur le modèle de `parcoursIA/deploy/` :

- [ ] `deploy/Dockerfile` : node:24-alpine ; `npm ci` + `npm run build` ; image finale avec `npm ci --omit=dev`,
      `src/`, `agents/`, `web/dist/` ; `CMD ["node", "--disable-warning=ExperimentalWarning", "src/server.ts"]` ;
      utilisateur non root.
- [ ] `deploy/k8s.yaml` dans l'espace de noms `site` :
  - Deployment avec `strategy: Recreate` (une seule base SQLite sur un volume RWO), `HOST=0.0.0.0`, `PORT=8080`,
    `DATA_DIR=/data`, `HIVE_URL=https://hive.fabienjegu.fr`, et depuis le Secret `hive-env` : `HIVE_VAULT_KEY` (sinon la
    clé du coffre est générée sur le volume : la sauvegarder avec). `ANTHROPIC_API_KEY` devient facultatif : la clé
    peut être saisie dans Réglages une fois Hive déployé ;
  - serveurs MCP lancés par Hive (`npx`) : l'image doit garder npm, et `HOME` doit être inscriptible (cache npx),
    par exemple `HOME=/data/home` ;
  - PVC `hive-data` (local-path, 1 Gi) ;
  - NetworkPolicy : l'espace de noms interdit tout par défaut (`tout-interdire`, entrée ET sortie). Autoriser
    l'entrée depuis Traefik sur 8080, la sortie DNS (kube-dns 53) et 443 vers Internet (même règle que `budget`),
    puis plus tard le port 5006 vers `budget` pour l'agent dépenses (et l'entrée correspondante côté `budget`) ;
  - Ingress `websecure` avec les middlewares `site-auth-lobby@kubernetescrd,site-security-headers@kubernetescrd`
    et cert-manager ; Ingress HTTP avec `site-redirect-https@kubernetescrd`.
- [ ] `deploy/deploy.sh` (tar → ssh nipoji → docker build → push localhost:5000 → kubectl apply).
- [ ] Secret : `kubectl -n site create secret generic hive-env --from-literal=HIVE_VAULT_KEY=$(openssl rand -base64 32)`
- [ ] Google OAuth en production : ajouter `https://hive.fabienjegu.fr/api/oauth/google/callback` aux URI de redirection
      de l'ID client (le retour de Google passe par le lobby : il faut être connecté au lobby dans ce navigateur).
- [ ] Vérifier s'il faut une entrée APPS dans `lobby/access.js` (comme pour parcours).
- [ ] Sauvegarde de `/data/hive.db` et de `/data/vault.key` (si la clé n'est pas dans le Secret) vers le Drive, comme
      `budget-sauvegarde`. Pas `registre-mcp.db` : c'est un cache (environ 70 Mo) reconstruit chaque nuit.
- [ ] La NetworkPolicy de sortie 443 couvre le registre MCP, l'API npm et l'API GitHub (copie et popularité).

## Plateforme

- [ ] **Serveurs MCP qui demandent une connexion OAuth** (beaucoup de serveurs distants du registre) : pas pris en
      charge, seuls les jetons fixes (en-tête) le sont. Le SDK MCP sait faire l'OAuth côté client : à brancher.
- [ ] Paquets MCP Python (`uvx`) et Docker du registre : non installables (seuls npm et les serveurs distants le sont).
- [ ] Modifier un serveur MCP installé depuis l'interface (aujourd'hui : supprimer et réinstaller).
- [ ] Étoiles GitHub dans le tri : vérifiées avec une API GitHub simulée seulement. Ajouter un vrai `github.token` et
      relancer « Mettre à jour » (environ 3 300 dépôts, une quarantaine de requêtes GraphQL).
- [ ] Les entrées en double (même paquet npm publié par plusieurs éditeurs) sont signalées, pas regroupées.
- [ ] Beaucoup d'outils activés gonflent chaque requête : utiliser la recherche d'outils de l'API (`defer_loading`)
      au-delà d'une vingtaine.
- [ ] Le contenu renvoyé par un outil (document Drive, page web) peut contenir des consignes piégées : garder les
      outils d'écriture « avec ton accord » sur les agents qui lisent du contenu extérieur.

- [ ] **Notifications** : un outil `notifier` (ntfy, Telegram ou mail : à choisir) pour qu'un agent planifié
      puisse te prévenir, et une alerte quand une action attend ta validation.
- [ ] **Déclencheur webhook** : `POST /api/agents/:id/declencher` avec un jeton, pour les services du cluster
      (ex. Actual après une synchro). Attention : en production l'API est derrière le lobby, donc appel interne
      par le Service Kubernetes.
- [ ] Les agents ne savent pas ce que tu as décidé pour leurs demandes (acceptée, refusée) : le leur dire à
      l'exécution suivante.
- [ ] **Purge du journal** : chaque tour enregistre la requête complète dans `run_events`, qui va grossir. Ajouter
      une durée de conservation.
- [ ] Suivi en direct par SSE au lieu d'interroger le serveur chaque seconde (page d'une exécution).
- [ ] Mise en cache du prompt (`cache_control`) dans le harnais modèle quand les prompts grossiront.
- [ ] Plafond de coût par agent ou par mois.
- [ ] Créer un agent depuis l'interface (aujourd'hui : `npm run nouvel-agent`).
- [ ] Un nouveau dossier d'agent n'est pris en compte qu'au redémarrage du serveur (automatique en local avec
      `npm run dev`, redéploiement en production).

Choix assumés (pas des oublis) : modifier le code depuis l'interface seulement en local (en production le code vient
du dépôt) ; pas d'authentification dans l'application (en production, c'est le lobby qui protège).

## Agents à construire

- [ ] **Dépenses** (Actual Budget, `budget.fabienjegu.fr`) : le serveur MCP `actual-mcp` du catalogue donne déjà les
      outils (lecture seule par défaut, `--enable-write` pour modifier). Reste le harnais : transactions sans catégorie →
      catégorie proposée par Claude → appliquée ou mise en validation, et une règle Actual proposée après plusieurs
      corrections identiques. Sinon, outil maison `src/tools/actual.ts` avec `@actual-app/api`. À préciser : comment arrivent les transactions (synchro bancaire ou import),
      le budget est-il chiffré, les règles Actual sont-elles déjà utilisées.
- [ ] **Mails** : fournisseur à préciser (Gmail ?). Lecture seule d'abord (résumé, tri, factures) ; toute action
      sortante passe par la validation, car le contenu d'un mail n'est pas fiable (injection de consignes).
