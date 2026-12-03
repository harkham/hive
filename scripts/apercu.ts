// L'aperçu de Hive, pour regarder l'interface sans toucher à de vraies données : le serveur sur des données jetables
// (un dossier temporaire, effacé à l'arrêt), le mot de passe déjà posé, et l'interface de développement de Vite
// (rechargée à chaque modification) sur http://localhost:5173. C'est ce que Claude Code lance pour voir le rendu de
// son travail (voir CLAUDE.md) :
//   npm run apercu
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const MOT_DE_PASSE = 'apercu-de-hive';
const ADRESSE = 'http://localhost:5173';
const racine = path.resolve(import.meta.dirname, '..');
const donnees = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-apercu-'));

// Le mot de passe, posé avant le démarrage : pas de code de première connexion à aller chercher.
process.env.DATA_DIR = donnees;
const { setPassword } = await import('../src/core/auth.ts');
const { db } = await import('../src/core/db.ts');
await setPassword(MOT_DE_PASSE);
db().close();

// Rien de l'environnement (un token, une clé d'API qui ferait de vrais appels) : seulement de quoi lancer node.
const env = { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? os.tmpdir(), DATA_DIR: donnees, HIVE_URL: ADRESSE };
const enfants: ChildProcess[] = [
  spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'src/server.ts'], { cwd: racine, env, stdio: 'inherit' }),
  // --strictPort : sur un autre port, l'interface ne serait plus à l'adresse annoncée (ni acceptée par le serveur).
  spawn(process.execPath, [path.join(racine, 'node_modules/vite/bin/vite.js'), '--config', 'web/vite.config.ts', '--strictPort'], { cwd: racine, env, stdio: 'inherit' }),
];
console.log(`Aperçu de Hive : ${ADRESSE}, mot de passe « ${MOT_DE_PASSE} » (données jetables, effacées à l'arrêt : ${donnees})`);

// L'un s'arrête (ou on arrête l'aperçu) : tout s'arrête, et les données jetables sont effacées.
const arreter = () => enfants.forEach((enfant) => enfant.exitCode === null && enfant.kill('SIGTERM'));
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, arreter);
let restants = enfants.length;
for (const enfant of enfants) {
  enfant.on('exit', () => {
    arreter();
    if (--restants === 0) {
      fs.rmSync(donnees, { recursive: true, force: true });
      process.exit(0);
    }
  });
}
