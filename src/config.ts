// Réglages de la plateforme, lus dans l'environnement (.env en local, Secret/Deployment sur nipoji).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// .env chargé ici plutôt qu'avec l'option --env-file-if-exists : combinée à node --watch, celle-ci fait redémarrer
// le serveur en boucle tant que .env n'existe pas. Les variables déjà définies (Secret sur le serveur) sont gardées.
const envFile = path.join(rootDir, '.env');
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);

const dataDir = path.resolve(rootDir, process.env.DATA_DIR ?? 'data');

export const config = {
  rootDir,
  port: Number(process.env.PORT ?? 3000),
  host: process.env.HOST ?? '127.0.0.1',
  dataDir,
  // Les harnais : le code des agents, dans le dépôt.
  harnessDir: path.join(rootDir, 'harnais'),
  // Les agents : des données (agent.json, instructions.md), créés et modifiés depuis l'interface.
  agentsDir: path.join(dataDir, 'agents'),
  // Les agents livrés avec Hive (Hive, Carnet), copiés dans agentsDir au premier démarrage.
  seedAgentsDir: path.join(rootDir, 'agents'),
  webDist: path.join(rootDir, 'web', 'dist'),
  timezone: process.env.FUSEAU ?? 'Europe/Paris',
  // Adresse publique de l'interface : sert de base aux redirections OAuth (Google Drive).
  publicUrl: (process.env.HIVE_URL ?? 'http://localhost:5173').replace(/\/$/, ''),
  // Modifier le code des agents depuis l'interface : seulement en local (npm run dev).
  // Sur le serveur, le code vient du dépôt et une modification faite dans le conteneur serait perdue au redéploiement.
  sourceEditing: process.env.HIVE_EDITION_CODE === '1',
  // Piper, la voix neuronale de la conversation vocale (deploy/piper) ; sans elle, les voix de l'appareil.
  piperUrl: process.env.PIPER_URL?.replace(/\/$/, '') || null,
  // Le lanceur de Claude Code (deploy/claude-code), dans son propre conteneur du pod : Hive lui demande de lancer
  // `claude` au lieu de le lancer lui-même. Sans lui (en local), Hive lance `claude` directement.
  claudeCodeLanceur: process.env.CLAUDE_CODE_LANCEUR?.replace(/\/$/, '') || null,
};
