// Réglages de la plateforme, lus dans l'environnement (.env en local, Secret/Deployment sur nipoji).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// .env chargé ici plutôt qu'avec l'option --env-file-if-exists : combinée à node --watch, celle-ci fait redémarrer
// le serveur en boucle tant que .env n'existe pas. Les variables déjà définies (Secret sur le serveur) sont gardées.
const envFile = path.join(rootDir, '.env');
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);

export const config = {
  rootDir,
  port: Number(process.env.PORT ?? 3000),
  host: process.env.HOST ?? '127.0.0.1',
  dataDir: path.resolve(rootDir, process.env.DATA_DIR ?? 'data'),
  agentsDir: path.join(rootDir, 'agents'),
  webDist: path.join(rootDir, 'web', 'dist'),
  timezone: process.env.FUSEAU ?? 'Europe/Paris',
  // Adresse publique de l'interface : sert de base aux redirections OAuth (Google Drive).
  publicUrl: (process.env.HIVE_URL ?? 'http://localhost:5173').replace(/\/$/, ''),
  // Modifier le code des agents depuis l'interface : seulement en local (npm run dev).
  // Sur le serveur, le code vient du dépôt et une modification faite dans le conteneur serait perdue au redéploiement.
  sourceEditing: process.env.HIVE_EDITION_CODE === '1',
};
