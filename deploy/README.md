# Déployer Hive sur Kubernetes (k3s)

`deploy/deploy.sh` publie Hive sur un serveur k3s joignable en SSH. Il envoie les fichiers utiles, construit l'image sur le
serveur, la pousse dans son registre local (`localhost:5000`), puis applique deux couches Kustomize :

- **`deploy/base/`**, dans ce dépôt : Hive lui-même (Service, volume `hive-data`, Deployment, règles réseau de base,
  Ingress avec un domaine d'exemple) et **Piper**, la voix neuronale de la conversation vocale (`piper.yaml` ; image
  `deploy/piper/`, construite une seule fois, environ 730 Mo, puis réutilisée tant que son Dockerfile ne change pas ;
  il n'accepte que Hive et n'a aucune sortie réseau). Rien de propre à une installation.
- **Ta configuration**, sur le serveur et hors de ce dépôt public : ton domaine, ton espace de noms, une éventuelle
  authentification devant Hive, et les accès en plus (un service du cluster pour un serveur MCP…). Au déploiement, elle est copiée dans
  `deploy/local`, à côté de la base, qu'elle reprend par `../base`. `deploy/exemple/` montre à quoi elle ressemble.

> [!IMPORTANT]
> Hive a sa propre connexion (README, « La connexion »). Juste après le premier déploiement, choisis son mot de passe
> avec le code de première connexion, écrit dans ses journaux ; il garde des secrets et peut lancer des programmes
> (serveurs MCP). Ici pour l'espace de noms `site` :
>
> ```bash
> ssh nipoji "KUBECONFIG=~/.kube/config kubectl -n site logs deploy/hive | grep 'Code de première connexion' | tail -1"
> ```
>
> Mot de passe oublié : `kubectl -n site exec deploy/hive -- node src/mot-de-passe-oublie.ts`, puis le nouveau code.

### Lancer un agent de l'extérieur

L'appel externe d'un agent (`POST /hooks/<agent>`, avec sa clé d'API dans l'en-tête `Authorization: Bearer`) passe sans
la connexion de Hive. Si tu ajoutes une authentification devant Hive (un middleware Traefik, un proxy…), un raccourci ou
un formulaire ne la passeront pas : ajoute alors à ta configuration un second Ingress, limité au chemin `/hooks/` (avec
la barre finale) et sans ce middleware. Hive n'y accepte que la clé d'un agent qui en a une ; tout le reste sous ce
chemin donne une 404.

### Envoyer des mails

Le paquet Mail parle SMTP sur les ports 465 et 587 : la NetworkPolicy de la base (`deploy/base/hive.yaml`) les laisse
sortir vers Internet, en plus de HTTPS. Si ta configuration remplace cette politique, garde ces deux ports.

### Claude Code sur le serveur (section Développement)

**État** : pas encore installé. La page Développement affiche « Claude Code n'est pas installé sur ce serveur », et
aucun projet ne peut y travailler. La route `/mcp/execution` (le pont de Claude Code vers les outils de Hive) répond 401
sans le secret d'une exécution ; comme aucune exécution ne l'ouvre, elle ne donne accès à rien.

**Pourquoi il n'est pas dans l'image de Hive** : dans le même conteneur, Claude Code (qui exécute le code des dépôts)
pourrait lire la clé du coffre et `/data`, donc tous les secrets. Détail dans le README, « Pourquoi Claude Code n'est
pas dans l'image de Hive ».

**Ce qu'il reste à faire** : un conteneur à part, dans le même pod que Hive.

```
pod hive
├─ conteneur hive          /data entier (base, coffre), HIVE_VAULT_KEY, git
│      │ « lance claude avec ces arguments » (127.0.0.1 seulement)
│      ▼
└─ conteneur claude-code   Claude Code, git, node et npm
                           ne voit que /data/espaces (les clones), sans la clé du coffre ni les processus de Hive
                           appelle les outils de Hive par le pont (127.0.0.1:8080, le même pod)
```

1. **Une image `deploy/claude-code/`** : Debian légère (sur Alpine, Claude Code demande des paquets en plus et le choix de son binaire a connu des bugs),
   Node, git, Claude Code, et un petit lanceur qui exécute `claude` à la demande de Hive. Il n'écoute que sur
   127.0.0.1 : seuls les conteneurs du pod peuvent l'appeler.
2. **Le harnais** passe par ce lanceur quand une variable d'environnement le désigne, au lieu de lancer `claude`
   lui-même (en local, rien ne change). La sonde de l'abonnement aussi.
3. **`/mcp/execution` n'accepte plus que 127.0.0.1** : fermée depuis Internet sans toucher à l'Ingress, joignable
   par le conteneur Claude Code puisqu'il est dans le pod.
4. **L'image de Hive reçoit git** : Hive prépare les branches, les range et les pousse lui-même (Alpine n'a pas git).
5. **Le Deployment** : le second conteneur, avec le volume `hive-data` monté seulement sur `espaces/` (même chemin
   que chez Hive), sans `envFrom: hive-env`, et une limite de mémoire d'environ 2 Go (builds, tests).
6. **Le volume** : 2 Go, c'est trop juste pour des clones et leurs `node_modules` : 10 à 20 Go, selon ce que permet le
   stockage de k3s.
7. **La NetworkPolicy** : ouvrir la sortie SSH (port 22, ou ceux de tes serveurs) pour le paquet Serveurs ; seuls
   HTTPS et SMTP sortent aujourd'hui. HTTPS suffit à Claude Code (API, GitHub, npm).
8. **Vérifier en local** avec Docker (deux conteneurs qui partagent un volume, comme dans le pod), puis sur le serveur :
   une tâche, l'arrêt au seuil, le pont, une commande SSH.

**Une fois déployé**, dans la page Développement du serveur : colle le token de l'abonnement (le coffre du serveur
n'est pas celui de ton Hive local), le jeton GitHub, puis connecte un dépôt et donne-lui un horaire.

## Une seule fois

1. **Ta configuration** : copie `deploy/exemple/` sur le serveur, ailleurs que dans le dépôt, et adapte-la (domaine,
   espace de noms, authentification). Par défaut, `deploy.sh` la cherche dans `~/projets/lobby/k8s/hive` ; sinon, donne
   son chemin avec `HIVE_OVERLAY`, et le serveur et l'espace de noms avec `HIVE_SSH_HOST` et `HIVE_NAMESPACE`.
2. **Le Secret** : la clé du coffre est générée sur le serveur et rangée dans le Secret `hive-env`, sans passer par ta
   machine (ici pour l'espace de noms `site`) :

   ```bash
   ssh nipoji 'KUBECONFIG=~/.kube/config kubectl -n site create secret generic hive-env --from-literal=HIVE_VAULT_KEY="$(openssl rand -base64 32)"'
   ```

   Garde-en une copie (gestionnaire de mots de passe) : sans elle, les secrets du coffre et les sauvegardes sont perdus.

   ```bash
   ssh nipoji "KUBECONFIG=~/.kube/config kubectl -n site get secret hive-env -o jsonpath='{.data.HIVE_VAULT_KEY}' | base64 -d"
   ```

   La clé API Claude se saisit ensuite dans Réglages (ou s'ajoute au Secret sous `ANTHROPIC_API_KEY`).

## À chaque version

```bash
deploy/deploy.sh
```

## Sur nipoji

La configuration de https://hive.fabienjegu.fr est dans le dépôt privé du lobby (`k8s/hive/`, sur nipoji et sur
GitHub) : l'espace de noms `site`, le login du lobby devant Hive, les en-têtes de sécurité, la redirection HTTP et l'accès
à Actual Budget pour l'agent Dépenses.

```bash
ssh nipoji 'KUBECONFIG=~/.kube/config kubectl -n site logs deploy/hive --tail=50'      # journaux
ssh nipoji 'KUBECONFIG=~/.kube/config kubectl -n site rollout restart deploy/hive'    # redémarrer
```

Les données sont sur le volume `hive-data` (`/data`), sauvegardées chaque nuit dans Google Drive (README, « La
sauvegarde ») ; `registre-mcp.db` et `home/` sont des caches.
