#!/usr/bin/env bash
# Publie Hive sur nipoji : https://hive.fabienjegu.fr/ (privé, login du lobby).
# Envoie les fichiers utiles, construit l'image sur le serveur, la pousse dans le registre local (localhost:5000)
# et applique deploy/k8s.yaml. Usage, depuis le Mac : deploy/deploy.sh   (depuis n'importe quel dossier)
set -euo pipefail
cd "$(dirname "$0")/.."

HOST=nipoji
TAG="$(git rev-parse --short HEAD)-$(date +%Y%m%d-%H%M%S)"

# COPYFILE_DISABLE et --no-xattrs : sans eux, le tar de macOS ajoute ses métadonnées (fichiers « ._* », attributs).
COPYFILE_DISABLE=1 tar czf - --no-xattrs --exclude=node_modules --exclude=.DS_Store --exclude=web/dist \
  package.json package-lock.json tsconfig.json src harnais agents web deploy \
  | ssh "$HOST" 'rm -rf ~/hive-build && mkdir ~/hive-build && tar xzf - -C ~/hive-build'

ssh "$HOST" "set -e; export KUBECONFIG=~/.kube/config; cd ~/hive-build
  kubectl -n site get secret hive-env >/dev/null 2>&1 || { echo 'Secret hive-env absent : voir deploy/README.md'; exit 1; }
  docker build -q -f deploy/Dockerfile -t localhost:5000/hive:$TAG .
  docker push -q localhost:5000/hive:$TAG
  sed 's/IMAGE_TAG/$TAG/' deploy/k8s.yaml | kubectl apply -f -
  kubectl -n site rollout status deploy/hive --timeout=240s"

echo "Publié : https://hive.fabienjegu.fr/ (version $TAG)"
