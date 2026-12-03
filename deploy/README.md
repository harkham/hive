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

Claude Code tourne dans **son propre conteneur, dans le pod de Hive** (`deploy/claude-code/`), pas dans l'image de
Hive : dans le même conteneur, lui qui exécute le code des dépôts pourrait lire la clé du coffre et `/data`, donc tous
les secrets (détail dans le README, « Pourquoi Claude Code n'est pas dans l'image de Hive »).

```
pod hive
├─ conteneur hive          /data entier (base, coffre), HIVE_VAULT_KEY, git
│      │ « lance claude avec ces arguments » (lanceur, 127.0.0.1:8090)
│      ▼
└─ conteneur claude-code   Claude Code, pnpm et Chromium (versions figées dans son Dockerfile), git, node, npm
                           ne voit que /data/espaces (volume hive-espaces : les clones)
                           appelle les outils de Hive par le pont (127.0.0.1:8080, le même pod)
```

- **Le lanceur** (`deploy/claude-code/lanceur.mjs`) n'écoute que sur 127.0.0.1 : seuls les conteneurs du pod
  l'appellent. Il ne lance que `claude`, dans un dossier sous `/data/espaces`, avec un HOME neuf à chaque fois, et
  renvoie sa sortie ligne par ligne (avec un battement toutes les 30 s, pour qu'une longue attente ne coupe rien).
  Hive l'utilise dès que `CLAUDE_CODE_LANCEUR` est défini (dans `deploy/base/hive.yaml`) ; sans elle (en local),
  Hive lance `claude` lui-même.
- **Ce que le conteneur ne voit pas** : la base, le coffre et sa clé (pas de `hive-env`), les processus de Hive.
  Le token de l'abonnement arrive avec chaque lancement, et le secret du pont avec chaque exécution.
- **Ce qu'il partage** : le réseau du pod. La NetworkPolicy vaut pour lui aussi (HTTPS, SMTP, SSH vers Internet,
  Piper, et ce que ta configuration ajoute, comme le budget). Depuis le pod, Hive ne répond qu'au pont
  (`/mcp/execution`) : le reste de son API refuse les connexions venues de 127.0.0.1. De l'extérieur, le pont
  n'existe pas (404). Un dépôt piégé pourrait encore envoyer ailleurs le token de l'abonnement (Claude Code en a
  besoin) : ne connecte que des dépôts dont tu connais le code.
- **Son navigateur** : Chromium sans écran et le serveur MCP de Playwright (versions figées dans son Dockerfile),
  sans le bac à sable de Chromium (Playwright le coupe sous Linux pour ce Chromium) : ce qui le contient, c'est le
  conteneur (utilisateur node, sans privilège) et son profil jetable. Il n'ouvre que les adresses locales, ni Hive (8080) ni le lanceur (8090), mais
  cette liste n'est pas une barrière : c'est le lanceur qui refuse toute requête venue d'un navigateur (en-tête
  `Origin`, ou un autre nom que 127.0.0.1). Quand Claude Code (ou la vérification) finit, le lanceur arrête tout ce
  que le lancement a lancé, repéré par une variable de son environnement (`HIVE_LANCEMENT`) : même dans une autre
  session (Claude Code y met ses tâches de fond, Playwright son navigateur), rien ne reste en route. Claude Code peut
  aussi arrêter lui-même une tâche de fond (`TaskStop`) : tant qu'elle tourne, il ne rend pas la main.
- **Les projets ne sont pas cloisonnés entre eux** : dans le conteneur, tout tourne sous le même utilisateur. Le code
  d'un dépôt peut lire le clone d'un autre projet, et le secret du pont d'une exécution en cours. Si c'est un problème,
  ne fais tourner qu'un projet à la fois.
- **SSH vers le réseau local** (nipoji lui-même, 192.168.…) : bloqué par la NetworkPolicy, qui exclut les adresses
  privées de la sortie vers Internet. Il faut une règle dans ta configuration.
- **Le déploiement** : `deploy.sh` construit l'image quand son dossier change, vérifie `claude --version` et le lanceur
  avant de la déployer (un conteneur qui ne démarre pas rendrait tout le pod indisponible, Hive compris), puis
  l'envoie au registre. Si un déploiement tourne mal : `kubectl -n site rollout undo deploy/hive`.
- **Une nouvelle version de Claude Code** : change la version dans `deploy/claude-code/Dockerfile`, puis déploie.
- **Le volume** `hive-espaces` (20 Go demandés ; avec local-path, c'est indicatif : la place libre du disque compte).
- **SSH** : la NetworkPolicy laisse sortir le port 22 vers Internet (paquet Serveurs). Un serveur du réseau local, ou
  sur un autre port, s'ajoute dans ta configuration.

**Après le déploiement**, dans la page Développement du serveur : colle le token de l'abonnement (le coffre du
serveur n'est pas celui de ton Hive local), le jeton GitHub, puis connecte un dépôt et donne-lui un horaire.

## Le serveur

Ce que `deploy.sh` et la base supposent déjà en place (nipoji : Ubuntu 26.04, k3s v1.37.2). Depuis ta machine, il faut
seulement un clone de ce dépôt et un accès SSH au serveur.

- **k3s**, installé selon [sa documentation](https://docs.k3s.io/quick-start) : la base attend son Traefik, son
  stockage local-path et sa prise en charge des NetworkPolicy, tels qu'il les installe. `deploy.sh` lance `kubectl`
  sur le serveur avec `KUBECONFIG=~/.kube/config`, une copie de la configuration de k3s lisible par l'utilisateur SSH :

  ```bash
  mkdir -p ~/.kube && sudo install -m 600 -o "$USER" -g "$USER" /etc/rancher/k3s/k3s.yaml ~/.kube/config
  ```

- **Docker**, utilisable sans sudo par l'utilisateur SSH (groupe `docker`) : les images se construisent sur le serveur.
- **Un registre local** sur 127.0.0.1:5000, où `deploy.sh` pousse les images et d'où k3s les tire :

  ```bash
  docker run -d --name registry --restart=always -p 127.0.0.1:5000:5000 -v registry-data:/var/lib/registry registry:2
  ```

  Déclare-le à k3s dans `/etc/rancher/k3s/registries.yaml`, puis `sudo systemctl restart k3s` :

  ```yaml
  mirrors:
    "localhost:5000":
      endpoint:
        - "http://127.0.0.1:5000"
  ```

- **cert-manager**, installé selon [sa documentation](https://cert-manager.io/docs/installation/), avec un émetteur
  nommé `letsencrypt` : l'Ingress de la base le demande pour son certificat (validation HTTP-01, par Traefik). À
  appliquer avec `kubectl apply -f` :

  ```yaml
  apiVersion: cert-manager.io/v1
  kind: ClusterIssuer
  metadata:
    name: letsencrypt
  spec:
    acme:
      server: https://acme-v02.api.letsencrypt.org/directory
      privateKeySecretRef:
        name: letsencrypt-account
      solvers:
        - http01:
            ingress:
              ingressClassName: traefik
  ```

- **Ton domaine** pointé vers le serveur, et les ports 80 et 443 ouverts depuis Internet : Let's Encrypt vérifie le
  domaine sur le port 80.
- **De la mémoire** : les limites des conteneurs font près de 5 Gio en tout (Claude Code 3 Gio, Hive 1 Gio, Piper
  768 Mio).
- **Sur Ubuntu 26.04**, le profil AppArmor corrigé : voir « Signaux refusés dans les conteneurs », plus bas.

## Une seule fois

1. **L'espace de noms** : le même à trois endroits, le `namespace:` de ta configuration, `HIVE_NAMESPACE` (`site` par
   défaut) et le Secret ci-dessous. Ici `site` :

   ```bash
   ssh nipoji 'KUBECONFIG=~/.kube/config kubectl create namespace site'
   ```

2. **Ta configuration** : copie `deploy/exemple/` sur le serveur, ailleurs que dans le dépôt, et adapte-la (domaine,
   espace de noms, authentification). Par défaut, `deploy.sh` la cherche dans `~/projets/lobby/k8s/hive` ; sinon, donne
   son chemin avec `HIVE_OVERLAY`, et le serveur et l'espace de noms avec `HIVE_SSH_HOST` et `HIVE_NAMESPACE`.
3. **Le Secret** : la clé du coffre est générée sur le serveur et rangée dans le Secret `hive-env`, sans passer par ta
   machine (ici pour l'espace de noms `site`) :

   ```bash
   ssh nipoji 'KUBECONFIG=~/.kube/config kubectl -n site create secret generic hive-env --from-literal=HIVE_VAULT_KEY="$(openssl rand -base64 32)"'
   ```

   Garde-en une copie (gestionnaire de mots de passe) : sans elle, les secrets du coffre et les sauvegardes sont perdus.

   ```bash
   ssh nipoji "KUBECONFIG=~/.kube/config kubectl -n site get secret hive-env -o jsonpath='{.data.HIVE_VAULT_KEY}' | base64 -d"
   ```

   La clé API Claude se saisit ensuite dans Réglages (ou s'ajoute au Secret sous `ANTHROPIC_API_KEY`).

### Signaux refusés dans les conteneurs (Ubuntu 26.04)

Sur Ubuntu 26.04 (noyau 7.0.0-41 et suivants), le profil AppArmor que le containerd de k3s (v1.37.2 et avant)
applique aux conteneurs refuse tout signal entre processus d'un même conteneur : `kill` y répond EACCES. Pour Claude
Code, ni « Arrêter », ni les délais, ni l'arrêt de ce qu'il laisse tourner n'agissent ; ailleurs, une base de données
peut ne plus démarrer. Le journal du noyau le montre :

```bash
ssh nipoji 'journalctl -k --since -1h | grep DENIED | grep operation=\"signal\" | grep cri-containerd'
```

Corrigé dans containerd ([#14487](https://github.com/containerd/containerd/pull/14487), v2.4.3), pas encore dans k3s
([k3s-io/k3s#15079](https://github.com/k3s-io/k3s/issues/15079)). En attendant, `deploy/apparmor/cri-containerd.apparmor.d`
est le profil que containerd génère, plus les deux règles de la correction. Installé dans `/etc/apparmor.d`, il est
chargé au démarrage de la machine, avant k3s, et containerd ne remplace pas un profil déjà chargé ; le recharger
corrige aussi les conteneurs en marche, sans redémarrage :

```bash
scp deploy/apparmor/cri-containerd.apparmor.d nipoji:
ssh -t nipoji 'sudo install -m 644 ~/cri-containerd.apparmor.d /etc/apparmor.d/ && sudo apparmor_parser -r /etc/apparmor.d/cri-containerd.apparmor.d'
```

Quand k3s embarquera un containerd corrigé, supprime `/etc/apparmor.d/cri-containerd.apparmor.d` : au démarrage
suivant, containerd chargera de nouveau son propre profil.

## À chaque version

```bash
deploy/deploy.sh
```

## Sur nipoji

La configuration de https://hive.fabienjegu.fr est dans le dépôt privé du lobby (`k8s/hive/`, sur nipoji et sur
GitHub) : l'espace de noms `site`, le passage par le lobby (Hive y est toujours ouvert, il a sa propre connexion ; le
lobby retire seulement son cookie de session), les en-têtes de sécurité, la redirection HTTP, l'accès à Actual Budget
pour l'agent Dépenses et le SSH vers nipoji lui-même (paquet Serveurs).

```bash
ssh nipoji 'KUBECONFIG=~/.kube/config kubectl -n site logs deploy/hive --tail=50'      # journaux
ssh nipoji 'KUBECONFIG=~/.kube/config kubectl -n site rollout restart deploy/hive'    # redémarrer
```

Les données sont sur le volume `hive-data` (`/data`), sauvegardées chaque nuit dans Google Drive (README, « La
sauvegarde ») ; `registre-mcp.db` et `home/` sont des caches.
