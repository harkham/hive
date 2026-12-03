// Le traitement des tickets par le harnais Claude Code, face au faux « claude » qui appelle les outils « ticket » par
// le vrai pont MCP : où atterrit chaque ticket, le choix (un, plusieurs, une liste, tous), l'arrêt et le seuil.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fauxClaude, lancer, preparerProjet, TOKEN } from './claude-code-process.partage.ts';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-tickets-'));
process.env.PATH = `${fauxClaude()}:${process.env.PATH}`;

const { default: Fastify } = await import('fastify');
const { registerDevApi } = await import('../src/api-dev.ts');
const { definirAdressePont } = await import('../src/core/pont-mcp.ts');
const t = await import('../src/core/tickets.ts');
const { db } = await import('../src/core/db.ts');

// Le pont n'existe que si Hive est à l'écoute : un serveur ici, sur un port libre.
const app = Fastify();
await registerDevApi(app);
await app.listen({ port: 0, host: '127.0.0.1' });
definirAdressePont(`http://127.0.0.1:${(app.server.address() as AddressInfo).port}`);
after(() => app.close());
before(preparerProjet);

const statuts = () => Object.fromEntries(t.listTickets('projet').map((x) => [x.titre, x.statut]));
const viderTickets = () => db().prepare('DELETE FROM dev_tickets').run();

test('tous les tickets : à valider (des commits), bloqué (une question, ou rien de fait), fini (rien à changer)', async () => {
  const fini = t.creerTicket('projet', { titre: 'ticket-fini' });
  t.creerTicket('projet', { titre: 'ticket-question' });
  t.creerTicket('projet', { titre: 'ticket-rien' });
  t.creerTicket('projet', { titre: 'ticket-vide' });
  const run = await (await lancer('Traiter les tickets : tous')).done;
  assert.equal(run.status, 'termine', run.error ?? '');
  assert.match(run.result ?? '', /^4 tickets traités : 1 à valider, 2 bloqués?, 1 fini\./);
  assert.deepEqual(statuts(), { 'ticket-fini': 'a_valider', 'ticket-question': 'bloque', 'ticket-rien': 'fini', 'ticket-vide': 'bloque' });

  const valide = t.getTicket(fini.id)!;
  assert.match(valide.branche ?? '', /^hive\/ticket-\d+-r\d+$/);
  assert.equal(valide.bilan, 'Fait et vérifié (jeton [secret masqué]).', 'le bilan vient de Claude Code, token masqué');
  assert.ok(!JSON.stringify(t.listTickets('projet')).includes(TOKEN));
  const question = t.listTickets('projet').find((x) => x.titre === 'ticket-question')!;
  assert.equal(question.question, 'Bleu ou vert ?');
  assert.match(t.listTickets('projet').find((x) => x.titre === 'ticket-vide')!.question ?? '', /n’a rien modifié/);

  // Répondu, le ticket bloqué repart en tête de « À faire » avec la réponse dans sa description.
  t.repondreTicket(question.id, 'Vert');
  assert.equal(t.prochainTicket('projet')!.id, question.id);
  viderTickets();
});

test('le choix : le premier seulement, ou une liste dans l’ordre donné', async () => {
  const a = t.creerTicket('projet', { titre: 'premier ticket-rien' });
  const b = t.creerTicket('projet', { titre: 'deuxième ticket-rien' });
  const c = t.creerTicket('projet', { titre: 'troisième ticket-rien' });
  await (await lancer('Traiter les tickets : 1 premier')).done;
  assert.deepEqual([a, b, c].map((x) => t.getTicket(x.id)!.statut), ['fini', 'a_faire', 'a_faire']);
  await (await lancer(`Traiter le ticket n°${c.id}`)).done;
  assert.deepEqual([a, b, c].map((x) => t.getTicket(x.id)!.statut), ['fini', 'a_faire', 'fini']);
  const rien = await (await lancer(`Traiter le ticket n°${c.id}`)).done;
  assert.equal(rien.result, 'Aucun ticket à faire.', 'un ticket qui n’est plus « À faire » est laissé de côté');
  viderTickets();
});

test('« Arrêter » pendant un ticket : il revient « À faire », et la suite n’est pas prise', async () => {
  const { cancelRun } = await import('../src/core/runner.ts');
  const long = t.creerTicket('projet', { titre: 'attendre' });
  const suivant = t.creerTicket('projet', { titre: 'suivant ticket-rien' });
  const { runId, done } = await lancer('Traiter les tickets : tous');
  setTimeout(() => cancelRun(runId), 700);
  const run = await done;
  assert.equal(run.status, 'termine');
  assert.match(run.result ?? '', /Arrêt : Arrêté à la demande/);
  assert.equal(t.getTicket(long.id)!.statut, 'a_faire');
  assert.equal(t.getTicket(suivant.id)!.statut, 'a_faire');
  viderTickets();
});

test('le seuil atteint pendant un ticket : il revient « À faire », sans publier, et rien d’autre ne part', async () => {
  const seuil = t.creerTicket('projet', { titre: 'seuil' });
  const suivant = t.creerTicket('projet', { titre: 'suivant ticket-rien' });
  const run = await (await lancer('Traiter les tickets : tous')).done;
  assert.match(run.result ?? '', /Arrêt : Seuil atteint/);
  assert.equal(t.getTicket(seuil.id)!.statut, 'a_faire');
  assert.equal(t.getTicket(suivant.id)!.statut, 'a_faire');
  db().prepare("DELETE FROM dev_settings WHERE key = 'claude-code.usage'").run();
  viderTickets();
});
