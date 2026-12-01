# Déployer Hive sur Kubernetes (k3s)

`deploy/deploy.sh` publie Hive sur un serveur k3s joignable en SSH. Il envoie les fichiers utiles, construit l'image sur le
serveur, la pousse dans son registre local (`localhost:5000`), puis applique deux couches Kustomize :

- **`deploy/base/`**, dans ce dépôt : Hive lui-même (Service, volume `hive-data`, Deployment, règles réseau de base,
  Ingress avec un domaine d'exemple) et **Piper**, la voix neuronale de la conversation vocale (`piper.yaml` ; image
  `deploy/piper/`, construite une seule fois, environ 730 Mo, puis réutilisée tant que son Dockerfile ne change pas ;
  il n'accepte que Hive et n'a aucune sortie réseau). Rien de propre à une installation.
- **Ta configuration**, sur le serveur et hors de ce dépôt public : ton domaine, ton espace de noms, l'authentification
  devant Hive, et les accès en plus (un service du cluster pour un serveur MCP…). Au déploiement, elle est copiée dans
  `deploy/local`, à côté de la base, qu'elle reprend par `../base`. `deploy/exemple/` montre à quoi elle ressemble.

> [!IMPORTANT]
> Hive n'a pas de connexion à lui : mets toujours une authentification devant (un middleware Traefik, un proxy…). Il
> garde des secrets et peut lancer des programmes (serveurs MCP).

### Lancer un agent de l'extérieur

L'appel externe d'un agent (`POST /hooks/<agent>`, avec sa clé d'API dans l'en-tête `Authorization: Bearer`) est fait
pour passer sans connexion : un raccourci ou un formulaire ne passent pas ton authentification. Si tu t'en sers, ajoute à
ta configuration un second Ingress, limité au chemin `/hooks/` (avec la barre finale) et sans le middleware
d'authentification. Hive n'y accepte que la clé d'un agent qui en a une ; tout le reste sous ce chemin donne une 404.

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
