# Image de Hive : construit l'interface (Vite), puis une image d'exécution avec les seules dépendances utiles.
# Contexte de build : la racine du dépôt (voir deploy/deploy.sh, qui n'envoie que les fichiers utiles).
FROM node:24-alpine AS build
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY web web
RUN npm run build

FROM node:24-alpine
ENV NODE_ENV=production
# git : Hive prépare, range et pousse les branches des projets de la section Développement.
RUN apk add --no-cache git
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
# Node 24 exécute le TypeScript directement : pas de compilation, le code servi est celui du dépôt.
COPY src src
COPY harnais harnais
COPY agents agents
COPY --from=build /src/web/dist web/dist
USER node
EXPOSE 8080
# HOME est sur le volume (cache de npx pour les serveurs MCP lancés par Hive) : on s'assure qu'il existe.
CMD ["sh", "-c", "mkdir -p \"$HOME\" && exec node --disable-warning=ExperimentalWarning src/server.ts"]
