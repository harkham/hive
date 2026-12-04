# À faire

État au 1er décembre 2026 : la plateforme tourne en local et sur https://hive.fabienjegu.fr (privé), avec un agent de démonstration (`carnet`), un coffre
pour les secrets, des outils extensibles (paquets intégrés + serveurs MCP, catalogue) et Google Drive.
Tests : `npm test` (120 tests : faux Claude, vrai serveur MCP local, Google, registre et API Files simulés) et
`npm run typecheck` passent. Le catalogue permet de parcourir tout le registre officiel MCP, trié par popularité.

## Pas encore vérifié

- [ ] **Développement (branche `developpement`, pas encore déployée)**. Vérifié en vrai, en local, le 2026-12-02 :
      Claude Code headless avec le token d'abonnement (`apiKeySource: none`), une tâche sur un dépôt local (branche,
      tests, commit), un outil refusé, l'arrêt au seuil (avant de lancer, et au premier `rate_limit_event`), un appel
      aux outils de Hive par le pont MCP jusqu'à un serveur SSH jetable, « Actualiser ». Reste à vérifier :
      - **GitHub** : rien n'a tourné avec un vrai jeton (connexion d'un dépôt, clone privé, push, pull request).
      - **Le seuil en cours de route** : Claude Code ne donne le niveau qu'au début ; Hive le redemande toutes les
        10 minutes (testé avec un faux Claude Code, pas encore vu se déclencher sur une vraie longue tâche).
      - **Un serveur réel**, et une commande « avec ton accord » répondue depuis le téléphone. Vérifié avec un serveur
        SSH jetable : une réponse donnée après 6 minutes arrive bien à Claude Code (délai du serveur `hive` dans sa
        configuration MCP : sans lui, Claude Code abandonne un outil silencieux au bout de 5 minutes).
      - **La production** : le conteneur Claude Code (deploy/README.md, « Claude Code sur le serveur ») tourne sur
        nipoji depuis le 2026-12-03 (cloison vérifiée : /data réduit aux clones, pas de clé du coffre, API de Hive
        refusée depuis le pod, pont introuvable d'Internet). Vérifié en vrai dans un pod imité par Docker (tâche, pont,
        attente de 6 minutes), pas encore sur nipoji : la première tâche attend le token dans la page du serveur.
      - **L'interface** vue sur captures seulement (clair, sombre, 400 px), avec des données d'exemple.
      - **Les tickets** (branche `tickets`) : vérifiés avec un faux Claude Code qui appelle leurs outils par le vrai
        pont (à valider, bloqué, fini, choix, arrêt, seuil) et par une vraie exécution minuscule en local (ticket
        traité, rangé « À valider » par Claude Code lui-même). Pas encore : sur le serveur, la pull request d'un ticket
        sur un vrai dépôt, et le passage « Fini » quand elle est fusionnée. Les modes « fusion automatique » et
        « directement sur main » n'ont jamais parlé à GitHub (fusion par l'API, push sans forcer).
      - **La vérification du projet** (lancée par Hive) : testée en local et par le lanceur (entrée fermée, CI=true,
        délai, espace remis au propre), pas encore sur un vrai projet du serveur (parcoursIA : `pnpm typecheck && pnpm
        check:all`).
      - **L'advisor Fable** (case du projet) : `--advisor fable` testé avec un faux Claude Code (en local et par le
        lanceur), et en vrai avec l'abonnement : en local, et sur nipoji en lançant `claude` directement dans son
        conteneur (HOME neuf, token du coffre, `claude-opus-5-5` de parcoursia) : advisor activé, Fable consulté, ni
        consentement ni crédits demandés (l'usage en plus du forfait est désactivé sur le compte). Pas encore lancé par
        Hive sur un vrai ticket.
      - **L'accès complet d'un serveur** (sudo sans mot de passe) : testé face au faux serveur SSH (test de connexion,
        ce que voit l'agent, la route), et la commande sudoers contrôlée par `visudo -cf` en local. Installée sur nipogi
        le 2026-12-03 (accès complet, mode automatique), « Tester la connexion » réussi ; pas encore utilisé par un agent
        sur une vraie tâche.
      - **Le déploiement du projet** (réglage serveur + commande, déployé le 2026-12-03) : testé face au faux serveur
        SSH, jamais lancé pour de vrai. Pour parcoursIA (son `deploy/serveur.sh`, dans le dépôt depuis ca06fa9) :
        1. Régler le déploiement de parcoursia : serveur Nipogi, commande
           `cd ~/parcoursIA 2>/dev/null || { git clone -q https://github.com/harkham/parcoursIA.git ~/parcoursIA && cd ~/parcoursIA; } && git fetch -q origin main && git reset -q --hard origin/main && sudo -n bash deploy/serveur.sh`.
        2. La lancer une fois à la main sur nipoji : `sudo -iu hive bash -c '<la commande>'`. Elle mettra aussi en ligne
           le QCM fusionné par Hive (#3), pas encore sur le site.
        3. Régler une vérification (aucune aujourd'hui, alors qu'il est en fusion automatique) : proposée,
           `pnpm install --frozen-lockfile && pnpm typecheck && pnpm exec vite build --config platform/web/vite.config.ts`
           (pas `check:all`, qui avait bloqué l'exécution 52), pas encore essayée.

- [ ] **Aucun vrai appel à Claude pour l'instant** (pas de clé API sur le Mac au moment de l'écriture). Saisir la clé
      dans Réglages (le refus d'une fausse clé par l'API est vérifié), lancer `npm run agent -- carnet "Que sais-tu de moi ?"` et vérifier que l'API accepte les paramètres du harnais
      modèle : `thinking: { type: 'adaptive', display: 'summarized' }`, `output_config.effort`, et la bascule vers un
      modèle de secours si Claude refuse (`betas: ['server-side-fallback-2026-07-01']` + `fallbacks: 'default'`),
      et le cache de prompt (`cache_control` sur le prompt système et au niveau de la requête) : au 2e tour, le
      journal doit afficher « dont N depuis le cache ».
      Si un paramètre est refusé, corriger `harnais/modele/harnais.ts`.
- [ ] Tester une demande « à valider » de bout en bout avec le vrai modèle (ex. « range le carnet » avec un doublon).
- [ ] **Chat et web avec le vrai modèle** (testés avec un faux Claude seulement) : une question d'actualité (recherche
      web, sources en fin de réponse), une question pour l'agent Carnet (tâche confiée, visible dans l'Historique),
      puis un deuxième message dans la même conversation (historique renvoyé, cache relu). Vérifier aussi qu'une
      réponse avec `pause_turn` (longue recherche) se termine bien.
- [ ] **Chat : réflexions écartées plutôt qu'une erreur 400** (`harnais/chat/harnais.ts`). Le prompt système et les outils
      changent d'un message à l'autre (date, carnet, agents), ce qui invalide les réflexions précédentes ; le chat
      envoie `thinking.block_binding.prefix_mismatch_behavior: 'drop_block'` (beta
      `thinking-binding-controls-2026-08-01`). Faire écrire une note au premier message, puis vérifier que le deuxième
      passe. Une 400 « bound to a different conversation » : le correctif n'a pas pris ; une 400 qui finit par
      `block_binding: Extra inputs are not permitted` : l'en-tête beta n'arrive pas à l'API.
- [ ] **Fichiers joints au chat avec la vraie API** : testés avec une API Files et un Claude simulés seulement (envoi,
      blocs `document`/`image` par `file_id`, suppression avec la conversation). Joindre une photo de téléphone, un PDF
      et un .csv, vérifier la réponse, puis un deuxième message qui s'y rapporte (fichiers relus depuis l'historique),
      et la suppression de la conversation (les fichiers disparaissent de la liste de l'API Files).
- [ ] **« Discuter » avec le vrai modèle** : testé avec un faux Claude (rapport joint comme document texte au premier
      message, encore joint si ce message échoue, pas répété ensuite). Ouvrir un rapport des Dépenses, « Discuter »,
      poser une question, puis une deuxième.
- [ ] **« Seulement s'il y a du nouveau » avec un vrai serveur MCP** : testé avec un outil du carnet. Deux appels réels à
      `runalyze__get_activities` à 40 s d'écart ont donné exactement le même résultat (la comparaison du résultat
      entier convient), mais aucune vérification planifiée n'a encore tourné sur Runalyze.
- [ ] **Conversation vocale sur un vrai téléphone** : testée avec un micro et une voix imités (boucle écoute → envoi →
      lecture → écoute, Interrompre, Terminer, arrêt après trois silences). Les voix du serveur sont celles de Google
      (Chirp 3 HD, clé dans Réglages → Voix, en production depuis le 2026-12-03 ; Piper retiré le 2026-12-04). À
      vérifier dans Chrome Android : la permission du micro, la lecture d'une réponse de Google qui arrive plusieurs
      secondes après l'appui, et l'écran qui reste allumé.
- [ ] **Nouveautés du 2026-12-04** : la réponse du chat en flux est vérifiée en vrai (une réponse de 3 100 caractères
      affichée dès 1,2 s au lieu de 11,5 s, et un second message après un outil du carnet). Pas encore : une action
      « À valider » décidée depuis le chat (par exemple un mail de Courrier demandé à Hive), et la notification de fin
      d'un scénario sur le téléphone (cocher d'abord « Fin des scénarios » dans Réglages, sur le téléphone).
- [ ] **Sauvegarde : une vraie restauration** : l'envoi, la rotation et le déchiffrement sont testés (Google simulé),
      et un envoi réel dans le dossier choisi a été vérifié. Restaurer une fois une sauvegarde sur une copie de Hive
      (en local) pour valider la marche à suivre du README.
- [ ] **Scénarios avec le vrai modèle** : testés avec un faux Claude seulement (branches, parallèle, retours,
      « pour chaque », « Demander »). Lancer un scénario en simulation puis pour de vrai, et vérifier que l'agent
      choisit bien sa sortie (`scenario_choisir_suite`) et qu'une étape suivie d'un « pour chaque » donne une liste
      propre (`scenario_transmettre_liste`). Regarder aussi ce que coûte une exécution, pour régler le plafond.
- [ ] **Envoi de mails avec un vrai serveur** : testé avec un faux SMTP (pièces jointes, limite par jour, mot de passe
      refusé, accord, simulation, attente dans un scénario). Ajouter un compte dans Outils → Mail (Gmail : mot de passe
      d'application), « Envoyer un test », puis un mail de Courrier (formulaire de l'onglet Lancer) avec un fichier
      joint, accepté dans « À valider ».
- [ ] **Fichiers et Courrier avec le vrai modèle** : testés avec un faux Claude (passage d'une étape à l'autre,
      boucles, « pour chaque », effacement, verrou du formulaire). Un scénario « Lettre (pdf_creer) → Courrier » :
      vérifier la mise en page du PDF, que Courrier joint le bon fichier sans inventer de destinataire, et en texte
      exact qu'il n'en change pas un mot. Un PDF du dossier partagé lu par `fichier_lire`.
- [ ] **`tache_non_faite` avec le vrai modèle** : testé avec un faux Claude seulement (exécution en erreur, raison et
      compte rendu, tâche confiée). Les essais réels de la Veille et d'Offres du 2026-12-03 (exécutions 55 et 56),
      réussis, ne l'ont pas appelé à tort ; reste à voir un agent qui échoue vraiment l'appeler.
- [ ] **Profil AppArmor corrigé sur nipoji** (installé le 2026-12-03 : sur Ubuntu 26.04, le profil du containerd de
      k3s v1.37.2 refusait tout signal entre processus d'un même conteneur, voir deploy/README.md, « Signaux refusés
      dans les conteneurs »). À retirer de `/etc/apparmor.d` quand k3s embarquera la correction de containerd
      (#14487, v2.4.3 ; k3s-io/k3s#15079).
- [ ] **Le navigateur de Claude Code** (Chromium et Playwright MCP) : éprouvé dans le pod le 2026-12-03, par le
      lanceur (page lourde, clic, format téléphone, capture nommée dans le dossier privé, lanceur et Internet bloqués,
      rien ne reste à la fin, 877 Mio au plus). Chromium tourne sans son bac à sable (Playwright le coupe sous Linux).
      Reste un vrai Claude Code sur un ticket (par exemple sur Hive, avec `npm run apercu` et le CLAUDE.md).
- [ ] **Page Notifications** : vérifiée sur une instance jetable avec des lignes insérées à la main (liste, compteur du
      menu, barre du haut et cloche sur téléphone, marquées vues seulement si la page est visible) ; pas encore avec un vrai envoi en production.
- [ ] Interface vérifiée seulement sur des captures (Chrome sans interface, 500 px de large minimum) : regarder sur
      un vrai téléphone.
- [ ] Tarifs de `src/core/cost.ts` : estimation à recouper avec la facture sur platform.claude.com.
- [ ] **Google Drive avec un vrai compte** : vérifié en vrai le 2026-12-03 par Offres (exécution 56) :
      `drive_chercher`, `drive_lire` sur un .docx (le CV, lu en texte) et `drive_tableur_ajouter` (tableur créé, trois
      lignes). Pas encore : `drive_lire` sur un Doc et un Sheet, et `drive_creer_document`.
- [ ] Serveurs MCP vérifiés : un serveur local de test, le serveur de démonstration officiel via `npx` (16 outils),
      et GitHub sans jeton (erreur propre). Pas encore essayé : GitHub avec un jeton, Actual Budget sur ton serveur.

## Déploiement sur nipoji (hive.fabienjegu.fr)

Fait le 1er décembre 2026 : `deploy/deploy.sh` (voir `deploy/README.md`). Image construite sur nipoji, espace de noms
`site`, volume `hive-data` (2 Gi), Secret `hive-env` avec `HIVE_VAULT_KEY` (générée sur le serveur), privé derrière
le lobby (sans session : redirection vers la connexion, API comprise), certificat Let's Encrypt, NetworkPolicy
(entrée Traefik, sortie DNS + HTTPS). Vérifié : sortie vers l'API Claude et vers le registre MCP.

- [ ] Ouvrir https://hive.fabienjegu.fr connecté au lobby et vérifier l'interface, puis saisir la clé API dans Réglages.
- [ ] Copier `HIVE_VAULT_KEY` dans un gestionnaire de mots de passe (commande dans `deploy/README.md`).
- [ ] Sauvegarde de `/data/hive.db` et `/data/agents/` (les agents créés depuis le site) vers le Drive, comme
      `budget-sauvegarde`. Pas `registre-mcp.db` : c'est un cache
      (environ 70 Mo) reconstruit chaque nuit.
- [ ] Google OAuth en production : ajouter `https://hive.fabienjegu.fr/api/oauth/google/callback` aux URI de redirection
      de l'ID client (le retour de Google passe par le lobby : il faut être connecté au lobby dans ce navigateur).
- [ ] Facultatif : une ligne « Hive » dans l'espace privé du lobby (`APPS` dans `lobby/access.js`). Pas nécessaire pour
      la protection, et Hive doit rester privé (il garde des secrets et peut lancer des programmes).

## Plateforme

- [ ] **OAuth des serveurs MCP avec un vrai service** : testé avec un faux Runalyze (ses vrais documents de
      découverte). À essayer avec Runalyze : l'identifiant et le secret de son menu MCP sont-ils bien une application
      OAuth, faut-il y déclarer l'adresse de retour, l'écran d'accord, puis le renouvellement après expiration.
- [ ] Paquets MCP Python (`uvx`) et Docker du registre : non installables (seuls npm et les serveurs distants le sont).
- [ ] Modifier un serveur MCP installé depuis l'interface (aujourd'hui : supprimer et réinstaller).
- [ ] Étoiles GitHub dans le tri : vérifiées avec une API GitHub simulée seulement. Ajouter un vrai `github.token` et
      relancer « Mettre à jour » (environ 3 300 dépôts, une quarantaine de requêtes GraphQL).
- [ ] Les entrées en double (même paquet npm publié par plusieurs éditeurs) sont signalées, pas regroupées.
- [ ] Beaucoup d'outils activés gonflent chaque requête : utiliser la recherche d'outils de l'API (`defer_loading`)
      au-delà d'une vingtaine.
- [ ] Le contenu renvoyé par un outil (document Drive, page web) peut contenir des consignes piégées. Par défaut, un
      outil activé s'exécute (choix assumé) : sur les agents qui lisent du contenu extérieur, mettre « avec ton
      accord » les outils qui modifient ou envoient quelque chose.

- [ ] **Notifications sur un vrai téléphone Android** : installer l'app, activer, « Envoyer un test ». Vérifié
      jusqu'ici avec Chrome sans interface : app installable selon Chrome, abonnement réel, envoi accepté par le
      service de push de Google, affichage par le service worker (simulé : Chrome sans interface ne reçoit pas
      les push). À voir aussi : la connexion au lobby à l'intérieur de l'app, et le retour après expiration.
- [ ] Notifications : boutons « Accepter / Refuser » dans la notification d'une action à valider (Android le
      permet). Pas fait pour l'instant : accepter d'un geste depuis l'écran verrouillé affaiblit la validation.
- [ ] **Déclencheur webhook** : `POST /api/agents/:id/declencher` avec un jeton, pour les services du cluster
      (ex. Actual après une synchro). Attention : en production l'API est derrière le lobby, donc appel interne
      par le Service Kubernetes.
- [ ] Les agents ne savent pas ce que tu as décidé pour leurs demandes (acceptée, refusée) : le leur dire à
      l'exécution suivante. Hive non plus, quand tu décides sous sa réponse dans le chat (son historique ne change pas).
- [ ] **Purge du journal** : chaque tour enregistre la requête complète dans `run_events`, qui va grossir. Ajouter
      une durée de conservation.
- [ ] Suivi en direct par SSE au lieu d'interroger le serveur (page d'une exécution, chat). Le chat affiche déjà sa
      réponse au fil de l'eau (depuis le 2026-12-04) en la relisant toutes les 400 ms : une réponse d'une phrase s'écrit
      plus vite et apparaît d'un coup.
- [ ] Chat : une liste numérotée dont les points sont séparés par des paragraphes s'affiche « 1. » à chaque point
      (vu le 2026-12-04 : chaque point devient sa propre liste dans `web/src/markdown.tsx`). Existait avant le flux.
- [ ] Chat : les longues conversations renvoient tout leur historique à chaque message (résultats de recherche
      compris). Au-delà d'une certaine taille : compaction (résumé côté API) ou nouvelle conversation proposée.
- [ ] Chat : renommer une conversation ; faire du chat la page d'accueil si c'est ce qui sert le plus.
- [ ] Carnet : si un jour il compte des centaines de notes, une recherche par le sens (embeddings Voyage + Qdrant,
      comme le chat du lobby) à la place de la recherche par mot-clé de `carnet_chercher`.
- [ ] Plafond de coût par agent ou par mois.
- [ ] Convertir un agent créé sur le site en harnais sur mesure en une commande (aujourd'hui : `npm run nouveau-harnais`,
      puis recréer l'agent avec ce harnais et recopier son rôle).

Choix assumés (pas des oublis) : modifier le code des harnais depuis l'interface seulement en local (en production le
code vient du dépôt ; les agents, eux, sont des données modifiables partout) ; pas d'authentification dans l'application (en production, c'est le lobby qui protège).

## Mail

- [ ] **Compte Google avec le vrai Google** : testé avec un faux Google (autorisation limitée à l'envoi, retour
      partagé avec Drive sans y toucher, envoi par l'API Gmail avec copie cachée, erreurs, révocation). À faire une
      fois : activer l'API Gmail dans le projet Google Cloud de Drive, vérifier que l'application est « en
      production ». Puis « Ajouter un compte Google », « Envoyer un test », un mail de Courrier avec une pièce
      jointe, et une deuxième adresse. Vérifier aussi un mail de près de 10 Mo (point d'envoi « upload » de Gmail).

## Scénarios

Pour les utiliser plus souvent :

- [ ] **Paramètres au lancement** (« ville : Rennes », « poste : React »), transmis à toutes les étapes, pour
      réutiliser un même scénario.
- [ ] **Lancer un scénario de l'extérieur** avec une clé d'API, comme un agent (`POST /hooks/…`).
- [ ] **Modèles prêts à l'emploi** (« Candidatures », « Veille puis Carnet ») et un bouton « Dupliquer ».

Plus tard, si le besoin apparaît :

- [ ] « Pour chaque » en parallèle (il faudrait qu'un même agent puisse tourner plusieurs fois à la fois).
- [ ] Un scénario comme étape d'un autre.
- [ ] Deux retours en parallèle vers la même étape : l'étape repart, sa première exécution est payée puis oubliée.
- [ ] Dans un graphe avec une boucle, monter une étape dans la liste peut changer quel lien est le retour (et quelle
      étape démarre) : le signaler dans l'éditeur.
- [ ] La question d'une étape « Demander » part sans extrait du résultat de l'étape d'avant (lisible sur la page
      de l'exécution) : en ajouter un court dans la notification.
- [ ] Éditer le schéma sur téléphone est peu pratique (la liste marche partout).

## Agents à construire

- [ ] **Dépenses** (Actual Budget, `budget.fabienjegu.fr`) : le serveur MCP `actual-mcp` du catalogue donne déjà les
      outils (lecture seule par défaut, `--enable-write` pour modifier). Reste le harnais : transactions sans catégorie →
      catégorie proposée par Claude → appliquée ou mise en validation, et une règle Actual proposée après plusieurs
      corrections identiques. Sinon, outil maison `src/tools/actual.ts` avec `@actual-app/api`. Proposé en premier le
      2026-12-04 (pas encore commencé).
      Les transactions arrivent par la synchro bancaire (CronJob `budget-synchro` sur nipoji, 6 h et 18 h, depuis le
      2026-12-04, dépôt `~/projets/budget`) : elle pourrait réveiller l'agent (`POST /hooks/<agent>`, avec sa clé)
      seulement quand elle a ramené des transactions, pour ne rien payer les autres fois. En production, l'appel passe
      par le Service Kubernetes de Hive (pas par le lobby), et la NetworkPolicy de `budget-synchro` n'autorise
      aujourd'hui que le DNS et `budget:5006` : y ajouter une sortie vers Hive.
      À préciser : le budget est-il chiffré, les règles Actual sont-elles déjà utilisées, quelles catégories.
- [ ] **Mails** : fournisseur à préciser (Gmail ?). Lecture seule d'abord (résumé, tri, factures) ; toute action
      sortante passe par la validation, car le contenu d'un mail n'est pas fiable (injection de consignes).
