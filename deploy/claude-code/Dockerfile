# Claude Code et son lanceur (lanceur.mjs), dans leur propre conteneur du pod de Hive : il ne voit que les clones des
# projets (/data/espaces), ni la base ni le coffre de Hive. Voir deploy/README.md, « Claude Code sur le serveur ».
# Debian plutôt qu'Alpine : Claude Code y demande moins de paquets, et le choix de son binaire y est plus sûr.
FROM node:24-bookworm-slim
# tini : premier processus du conteneur, il transmet l'arrêt au lanceur et ramasse les processus orphelins (npm test…).
RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates tini \
  && rm -rf /var/lib/apt/lists/*
# Les versions sont figées : une nouvelle version se choisit ici, puis se déploie (jamais de mise à jour seule).
# pnpm : pour les projets qui l'utilisent (installer les dépendances, lancer les tests).
RUN npm install -g @anthropic-ai/claude-code@2.1.334 pnpm@12.25.1 && npm cache clean --force
# Un navigateur pour Claude Code : le serveur MCP de Playwright et son Chromium sans écran (avec les bibliothèques
# système qu'il demande), pour lancer le projet et en voir le rendu. Le lanceur ne transmet pas l'environnement de
# l'image : le harnais redonne PLAYWRIGHT_BROWSERS_PATH au serveur, dans sa configuration MCP.
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
RUN npm install -g @playwright/mcp@0.0.86 && npm cache clean --force \
  && node /usr/local/lib/node_modules/@playwright/mcp/node_modules/playwright/cli.js install --with-deps chromium \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY lanceur.mjs ./
USER node
# PNPM_CONFIG_STRICT_DEP_BUILDS=false : pnpm bloque les scripts d'installation des dépendances (aucun postinstall venu
# de npm ne s'exécute) sans faire échouer l'installation pour autant.
ENV PORT=8090 ESPACES_DIR=/data/espaces DISABLE_AUTOUPDATER=1 PNPM_CONFIG_STRICT_DEP_BUILDS=false
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "/app/lanceur.mjs"]
