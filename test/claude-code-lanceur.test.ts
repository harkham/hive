// Le harnais Claude Code par le lanceur de son conteneur (deploy/claude-code/lanceur.mjs), démarré ici avec un faux
// « claude » : les mêmes tests qu'en local, plus ce qui est propre au lanceur et au pod (dossier refusé, lanceur arrêté
// en pleine tâche, connexions venues du pod limitées au pont). Hive lui-même n'a pas « claude » dans son PATH ici :
// tout passe forcément par le lanceur.
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { after, before, test } from 'node:test';
import { fauxClaude, lancer, preparerProjet, testsCommuns } from './claude-code-process.partage.ts';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-lanceur-'));
const ESPACES = path.join(process.env.DATA_DIR, 'espaces');
const faux = fauxClaude();
const LANCEUR = path.resolve(import.meta.dirname, '../deploy/claude-code/lanceur.mjs');

/** Démarre le lanceur (sur le port donné, ou un port libre) ; renvoie le process et son port. */
async function demarrerLanceur(port = 0): Promise<{ lanceur: ChildProcess; port: number }> {
  const lanceur = spawn(process.execPath, [LANCEUR], {
    env: { PATH: `${faux}:${process.env.PATH}`, PORT: String(port), ESPACES_DIR: ESPACES },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const ligne = await new Promise<string>((resolve) => readline.createInterface({ input: lanceur.stdout! }).once('line', resolve));
  return { lanceur, port: Number(ligne.match(/127\.0\.0\.1:(\d+)/)![1]) };
}

let { lanceur, port } = await demarrerLanceur();
process.env.CLAUDE_CODE_LANCEUR = `http://127.0.0.1:${port}`;
process.env.PATH = '/usr/bin:/bin'; // pas de « claude » pour Hive : tout doit passer par le lanceur
after(() => lanceur.kill('SIGTERM'));

before(preparerProjet);
testsCommuns();

test('le lanceur : la version de Claude Code, et un dossier hors des espaces de travail refusé', async () => {
  const { versionClaude } = await import('../src/core/lanceur.ts');
  assert.equal(await versionClaude(), '0.0.0 (faux Claude Code)');
  const refus = await fetch(`http://127.0.0.1:${port}/lancer`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ args: ['-p'], cwd: os.tmpdir(), env: {}, stdin: '' }),
  });
  assert.equal(refus.status, 400);
  // Un lien dans les espaces vers l'extérieur : refusé aussi (chemin réel).
  fs.symlinkSync(os.tmpdir(), path.join(ESPACES, 'dehors'));
  const lien = await fetch(`http://127.0.0.1:${port}/lancer`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ args: ['-p'], cwd: path.join(ESPACES, 'dehors'), env: {}, stdin: '' }),
  });
  assert.equal(lien.status, 400);
});

test('le conteneur de Claude Code arrêté en pleine tâche : une erreur, puis le projet repart', async () => {
  const { runId, done } = await lancer('attendre');
  void runId;
  setTimeout(() => lanceur.kill('SIGTERM'), 600);
  const run = await done;
  assert.equal(run.status, 'erreur');
  assert.match(run.error ?? '', /sans résultat|lanceur/);
  ({ lanceur } = await demarrerLanceur(port));
  const suivante = await (await lancer('normal')).done;
  assert.equal(suivante.status, 'termine', suivante.error ?? '');
});

test('depuis le pod, Hive ne répond qu’au pont ; de l’extérieur, le pont n’existe pas', async () => {
  const { buildApp } = await import('../src/app.ts');
  const app = await buildApp();
  const local = await app.inject({ method: 'GET', url: '/api/overview', remoteAddress: '127.0.0.1' });
  assert.equal(local.statusCode, 403);
  const exterieur = await app.inject({ method: 'GET', url: '/api/overview', remoteAddress: '10.42.0.7' });
  assert.equal(exterieur.statusCode, 401, 'de l’extérieur : la connexion habituelle');
  const pontDehors = await app.inject({ method: 'POST', url: '/mcp/execution', remoteAddress: '10.42.0.7', payload: {} });
  assert.equal(pontDehors.statusCode, 404);
  const pontLocal = await app.inject({ method: 'POST', url: '/mcp/execution', remoteAddress: '127.0.0.1', payload: {} });
  assert.equal(pontLocal.statusCode, 401, 'depuis le pod, sans le secret d’une exécution');
  await app.close();
});
