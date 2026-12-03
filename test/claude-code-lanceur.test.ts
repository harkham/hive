// Le harnais Claude Code par le lanceur de son conteneur (deploy/claude-code/lanceur.mjs), démarré ici avec un faux
// « claude » : les mêmes tests qu'en local, plus ce qui est propre au lanceur et au pod (dossier refusé, lanceur arrêté
// en pleine tâche, connexions venues du pod limitées au pont). Hive lui-même n'a pas « claude » dans son PATH ici :
// tout passe forcément par le lanceur.
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { after, before, test } from 'node:test';
import { fauxClaude, lancer, preparerProjet, testsCommuns } from './claude-code-process.partage.ts';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-lanceur-'));
const ESPACES = path.join(process.env.DATA_DIR, 'espaces');
const faux = fauxClaude();
const LANCEUR = path.resolve(import.meta.dirname, '../deploy/claude-code/lanceur.mjs');
// Le PATH du lanceur (node pour le faux « claude ») : pris avant que celui de Hive soit réduit, plus bas.
const PATH_LANCEUR = `${faux}:${process.env.PATH}`;

/** Démarre le lanceur (sur le port donné, ou un port libre) ; renvoie le process et son port. */
async function demarrerLanceur(port = 0): Promise<{ lanceur: ChildProcess; port: number }> {
  const lanceur = spawn(process.execPath, [LANCEUR], {
    env: { PATH: PATH_LANCEUR, PORT: String(port), ESPACES_DIR: ESPACES },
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

test('le lanceur refuse un navigateur : une requête avec Origin, ou adressée à un autre nom que 127.0.0.1', async () => {
  const { espaceDe } = await import('../src/core/espaces.ts');
  const temoin = path.join(espaceDe('projet'), 'navigateur.txt');
  const poster = (headers: Record<string, string>) =>
    new Promise<number>((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: '/commande', headers: { 'content-type': 'text/plain', ...headers } }, (res) => {
        res.resume();
        resolve(res.statusCode!);
      });
      req.on('error', reject);
      req.end(JSON.stringify({ commande: `touch ${temoin}`, cwd: espaceDe('projet'), env: {} }));
    });
  assert.equal(await poster({ origin: 'http://localhost:5173' }), 403);
  assert.equal(await poster({ host: `exemple.fr:${port}` }), 403);
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(fs.existsSync(temoin), false);
});

test('ce que Claude Code laisse tourner (un serveur de développement) est arrêté quand il a fini', async () => {
  const run = await (await lancer('laisser-enfant')).done;
  assert.equal(run.status, 'termine', run.error ?? '');
  const pid = Number(fs.readFileSync(path.join(faux, 'enfant.pid'), 'utf8'));
  const vivant = () => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  for (let i = 0; i < 100 && vivant(); i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(vivant(), false);
});

test('une tâche de fond dans sa propre session (comme Claude Code les lance) est arrêtée aussi quand il a fini', async () => {
  const run = await (await lancer('laisser-session')).done;
  assert.equal(run.status, 'termine', run.error ?? '');
  const pid = Number(fs.readFileSync(path.join(faux, 'session.pid'), 'utf8'));
  const vivant = () => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  try {
    for (let i = 0; i < 160 && vivant(); i++) await new Promise((r) => setTimeout(r, 50));
    assert.equal(vivant(), false);
  } finally {
    if (vivant()) process.kill(pid, 'SIGKILL');
  }
});

test('par le lanceur, Claude Code a un navigateur limité au local, ses captures dans le dossier privé ; pas en simulation', async () => {
  const lire = () => JSON.parse(fs.readFileSync(path.join(faux, 'config.json'), 'utf8')) as { argv: string[]; mcp: { mcpServers: Record<string, { args: string[]; env: Record<string, string> }> } | null };
  const run = await (await lancer('config-mcp')).done;
  assert.equal(run.status, 'termine', run.error ?? '');
  const { argv, mcp } = lire();
  assert.ok(argv.includes('mcp__navigateur'));
  const navigateur = mcp!.mcpServers.navigateur!;
  const sortie = navigateur.args[navigateur.args.indexOf('--output-dir') + 1]!;
  assert.match(sortie, /^\/.+\/lancement-[^/]+\/navigateur$/, 'le vrai dossier privé, hors du clone');
  assert.ok(!sortie.includes('{{prive}}'));
  // Démarré dans ce dossier, qui lui sert de dossier de travail : une capture nommée y va aussi, pas dans le clone.
  assert.equal(navigateur.args[2], sortie);
  assert.ok(navigateur.args.includes('--ignore-roots'));
  assert.equal(navigateur.args[navigateur.args.indexOf('--allowed-origins') + 1], 'http://localhost:*;http://127.0.0.1:*');
  assert.match(navigateur.args[navigateur.args.indexOf('--blocked-origins') + 1]!, /127\.0\.0\.1:8090/);
  assert.equal(navigateur.env.PLAYWRIGHT_BROWSERS_PATH, '/ms-playwright');

  const { startRun } = await import('../src/core/runner.ts');
  const simulation = await startRun('projet', { trigger: 'test', task: 'config-mcp', dryRun: true }).done;
  assert.equal(simulation.status, 'termine', simulation.error ?? '');
  assert.ok(!lire().argv.includes('mcp__navigateur'));
  assert.equal(lire().mcp?.mcpServers.navigateur, undefined);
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

test('la connexion au lanceur coupée en plein ticket, Claude Code déjà au travail : « Bloqué » (pas « À faire »), le travail gardé', async () => {
  const t = await import('../src/core/tickets.ts');
  const { espaceDe } = await import('../src/core/espaces.ts');
  const fait = path.join(espaceDe('projet'), 'fait.txt');
  fs.rmSync(fait, { force: true });
  const ticket = t.creerTicket('projet', { titre: 'travail-puis-attendre' });
  try {
    const { done } = await lancer('Traiter les tickets : tous');
    for (let i = 0; i < 200 && !fs.existsSync(fait); i++) await new Promise((r) => setTimeout(r, 50));
    // Coupé net, sans « fin » du lanceur : comme le redéploiement qui a interrompu l'exécution n°52.
    lanceur.kill('SIGKILL');
    const run = await done;
    try {
      process.kill(Number(fs.readFileSync(path.join(faux, 'dernier.pid'), 'utf8')), 'SIGKILL'); // le faux, resté orphelin
    } catch {
      // déjà fini
    }
    ({ lanceur } = await demarrerLanceur(port));
    const apres = t.getTicket(ticket.id)!;
    assert.equal(apres.statut, 'bloque', `${run.status} : ${run.error ?? run.result}`);
    assert.match(apres.question ?? '', /lanceur/);
    assert.match(apres.bilan ?? '', /reste sur sa branche/);
    assert.match(apres.branche ?? '', /^hive\/ticket-/);
  } finally {
    t.supprimerTicket(ticket.id);
  }
});

test('les tickets par le lanceur : rangés d’après ce que Claude Code dit par le pont', async () => {
  const { default: Fastify } = await import('fastify');
  const { registerDevApi } = await import('../src/api-dev.ts');
  const { definirAdressePont } = await import('../src/core/pont-mcp.ts');
  const t = await import('../src/core/tickets.ts');
  const pont = Fastify();
  await registerDevApi(pont);
  await pont.listen({ port: 0, host: '127.0.0.1' });
  definirAdressePont(`http://127.0.0.1:${(pont.server.address() as { port: number }).port}`);
  try {
    const fini = t.creerTicket('projet', { titre: 'ticket-fini' });
    const question = t.creerTicket('projet', { titre: 'ticket-question' });
    const run = await (await lancer('Traiter les tickets : tous')).done;
    assert.equal(run.status, 'termine', run.error ?? '');
    assert.equal(t.getTicket(fini.id)!.statut, 'a_valider');
    assert.match(t.getTicket(fini.id)!.bilan ?? '', /\[secret masqué\]/);
    assert.equal(t.getTicket(question.id)!.statut, 'bloque');
    assert.equal(t.getTicket(question.id)!.question, 'Bleu ou vert ?');
  } finally {
    await pont.close();
  }
});

test('la vérification par le lanceur : entrée fermée, CI=true, délai', async () => {
  const { verifier } = await import('../src/core/verification.ts');
  const lu = await verifier('projet', 'read x; echo "lu:[$x] CI=$CI"');
  assert.equal(lu.ok, true, lu.sortie);
  assert.equal(lu.sortie, 'lu:[] CI=true');
  const longue = await verifier('projet', 'sleep 30', undefined, 300);
  assert.deepEqual([longue.ok, longue.code, longue.delai], [false, null, true]);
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
