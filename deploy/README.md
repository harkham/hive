# Déployer Hive sur nipoji

## Une seule fois : le Secret

La clé du coffre est générée sur le serveur et rangée dans le Secret `hive-env`, sans passer par le Mac :

```bash
ssh nipoji 'KUBECONFIG=~/.kube/config kubectl -n site create secret generic hive-env --from-literal=HIVE_VAULT_KEY="$(openssl rand -base64 32)"'
```

Garde-en une copie (gestionnaire de mots de passe) : sans elle, les secrets du coffre sont perdus.

```bash
ssh nipoji "KUBECONFIG=~/.kube/config kubectl -n site get secret hive-env -o jsonpath='{.data.HIVE_VAULT_KEY}' | base64 -d"
```

La clé API Claude se saisit ensuite dans Réglages (ou s'ajoute au Secret sous `ANTHROPIC_API_KEY`).

## À chaque version

```bash
deploy/deploy.sh
```

Construit l'image sur nipoji, la pousse dans le registre local et applique `deploy/k8s.yaml`.

## Utile

```bash
ssh nipoji 'KUBECONFIG=~/.kube/config kubectl -n site logs deploy/hive --tail=50'      # journaux
ssh nipoji 'KUBECONFIG=~/.kube/config kubectl -n site rollout restart deploy/hive'    # redémarrer
```

Les données sont sur le volume `hive-data` (`/data`) : `hive.db` et `agents/` (les agents, créés depuis le site) sont à
sauvegarder, `registre-mcp.db` est un cache.
