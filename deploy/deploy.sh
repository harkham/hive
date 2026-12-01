#!/usr/bin/env bash
# Publie Hive sur un serveur k3s joignable en SSH : envoie les fichiers utiles, construit l'image sur le serveur, la pousse
# dans son registre local (localhost:5000), puis applique la base générique (deploy/base) complétée par ta configuration
# (domaine, espace de noms, protections), qui vit sur le serveur, hors de ce dépôt public : voir deploy/README.md.
# Usage : deploy/deploy.sh   (depuis n'importe quel dossier)
#   HIVE_SSH_HOST   le serveur (hôte SSH)                         nipoji par défaut
#   HIVE_OVERLAY    ta configuration Kustomize, sur le serveur      ~/projets/lobby/k8s/hive par défaut
#   HIVE_NAMESPACE  son espace de noms                             site par défaut
set -euo pipefail
cd "$(dirname "$0")/.."

HOST="${HIVE_SSH_HOST:-nipoji}"
OVERLAY="${HIVE_OVERLAY:-~/projets/lobby/k8s/hive}"
NAMESPACE="${HIVE_NAMESPACE:-site}"
TAG="$(git rev-parse --short HEAD)-$(date +%Y%m%d-%H%M%S)"

# COPYFILE_DISABLE et --no-xattrs : sans eux, le tar de macOS ajoute ses métadonnées (fichiers « ._* », attributs).
COPYFILE_DISABLE=1 tar czf - --no-xattrs --exclude=node_modules --exclude=.DS_Store --exclude=web/dist \
  package.json package-lock.json tsconfig.json src harnais agents web deploy \
  | ssh "$HOST" 'rm -rf ~/hive-build && mkdir ~/hive-build && tar xzf - -C ~/hive-build'

ssh "$HOST" "set -e; export KUBECONFIG=~/.kube/config; cd ~/hive-build
  test -f $OVERLAY/kustomization.yaml || { echo 'Configuration introuvable sur le serveur : $OVERLAY (voir deploy/README.md)'; exit 1; }
  # Ta configuration, à côté de la base : elle la reprend par « ../base ».
  rm -rf deploy/local && cp -r $OVERLAY deploy/local
  kubectl -n $NAMESPACE get secret hive-env >/dev/null 2>&1 || { echo 'Secret hive-env absent : voir deploy/README.md'; exit 1; }
  docker build -q -f deploy/Dockerfile -t localhost:5000/hive:$TAG .
  docker push -q localhost:5000/hive:$TAG
  kubectl kustomize deploy/local | sed 's/IMAGE_TAG/$TAG/' | kubectl apply -f -
  kubectl -n $NAMESPACE rollout status deploy/hive --timeout=240s
  echo \"Publié : https://\$(kubectl -n $NAMESPACE get ingress hive -o jsonpath='{.spec.rules[0].host}')/ (version $TAG)\""
