# Claude Code et son lanceur (lanceur.mjs), dans leur propre conteneur du pod de Hive : il ne voit que les clones des
# projets (/data/espaces), ni la base ni le coffre de Hive. Voir deploy/README.md, « Claude Code sur le serveur ».
# Debian plutôt qu'Alpine : Claude Code y demande moins de paquets, et le choix de son binaire y est plus sûr.
FROM node:24-bookworm-slim
# tini : premier processus du conteneur, il transmet l'arrêt au lanceur et ramasse les processus orphelins (npm test…).
RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates tini \
  && rm -rf /var/lib/apt/lists/*
# La version de Claude Code est figée : une nouvelle version se choisit ici, puis se déploie (jamais de mise à jour seule).
RUN npm install -g @anthropic-ai/claude-code@2.1.334 && npm cache clean --force
WORKDIR /app
COPY lanceur.mjs ./
USER node
ENV PORT=8090 ESPACES_DIR=/data/espaces DISABLE_AUTOUPDATER=1
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "/app/lanceur.mjs"]
