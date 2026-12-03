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
  assert.equal(run.status, 'annule', 'l’exécution finit « Arrêté », pas « Terminé »');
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

/** Attend la fin d'une exécution (lancée par une route). */
async function finDe(runId: number) {
  const { getRun } = await import('../src/core/runs.ts');
  for (let i = 0; i < 200; i++) {
    const run = getRun(runId)!;
    if (run.status !== 'en_cours') return run;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('exécution trop longue');
}

test('par les routes : créer des tickets, « Traiter » les 2 premiers, la page du projet les montre rangés', async () => {
  const creer = (titre: string) => app.inject({ method: 'POST', url: '/api/dev/projets/projet/tickets', payload: { titre } }).then((r) => r.json());
  const a = await creer('a ticket-rien');
  const b = await creer('b ticket-fini');
  const c = await creer('c ticket-rien');
  const lance = await app.inject({ method: 'POST', url: '/api/dev/projets/projet/traiter', payload: { mode: 'nombre', nombre: 2 } });
  assert.equal(lance.statusCode, 200, lance.body);
  const run = await finDe(lance.json().runId);
  assert.equal(run.task, 'Traiter les tickets : 2 premiers');
  const page = (await app.inject({ method: 'GET', url: '/api/dev/projets/projet' })).json();
  const statut = (id: number) => page.tickets.find((x: { id: number }) => x.id === id).statut;
  assert.deepEqual([statut(a.id), statut(b.id), statut(c.id)], ['fini', 'a_valider', 'a_faire']);
  // Une liste vide est refusée (400 dans l'application, qui traduit les erreurs de validation ; ici, sans elle, 500).
  const refus = await app.inject({ method: 'POST', url: '/api/dev/projets/projet/traiter', payload: { mode: 'liste', ids: [] } });
  assert.ok(refus.statusCode >= 400);
  viderTickets();
});

test('Claude Code absent (une panne avant le démarrage) : le ticket reste « À faire », l’exécution échoue', async () => {
  const ticket = t.creerTicket('projet', { titre: 'ticket-rien' });
  const avant = process.env.PATH;
  process.env.PATH = '/usr/bin:/bin';
  try {
    const run = await (await lancer('Traiter les tickets : tous')).done;
    assert.equal(run.status, 'erreur');
    assert.match(run.error ?? '', /Tickets non traités : Claude Code n’est pas installé/);
    assert.equal(t.getTicket(ticket.id)!.statut, 'a_faire');
  } finally {
    process.env.PATH = avant;
  }
  viderTickets();
});

test('« Publier » après coup : le ticket bloqué sur la publication reçoit sa pull request et passe « À valider »', () => {
  const ticket = t.creerTicket('projet', { titre: 'publication ratée' });
  db().prepare("UPDATE dev_tickets SET statut = 'bloque', question = 'Publication impossible', branche = 'hive/ticket-9-r9' WHERE id = ?").run(ticket.id);
  const relie = t.relierPublication('projet', 'hive/ticket-9-r9', { number: 7, url: 'https://github.com/h/p/pull/7' });
  assert.equal(relie?.statut, 'a_valider');
  assert.equal(relie?.pr_numero, 7);
  assert.equal(relie?.question, null);
  assert.equal(t.relierPublication('projet', 'hive/autre', { number: 8, url: 'x' }), undefined);
  // Une exécution interrompue n'a pas noté sa branche : le numéro dans le nom suffit.
  const interrompu = t.creerTicket('projet', { titre: 'interrompu' });
  const lie = t.relierPublication('projet', `hive/ticket-${interrompu.id}-r52`, { number: 9, url: 'https://github.com/h/p/pull/9' });
  assert.equal(lie?.id, interrompu.id);
  assert.equal(lie?.statut, 'a_valider');
  assert.equal(lie?.branche, `hive/ticket-${interrompu.id}-r52`);
  // Et quand sa pull request est fusionnée, il passe « Fini ».
  assert.equal(t.ticketsFusionnes('projet', [7]), 1);
  assert.equal(t.getTicket(ticket.id)!.statut, 'fini');
  viderTickets();
});

test('le mode de fusion : réglé par projet relié à GitHub, refusé pour un projet local', async () => {
  const refus = await app.inject({ method: 'PUT', url: '/api/dev/projets/projet/publication', payload: { mode: 'fusion' } });
  assert.ok(refus.statusCode >= 400, 'projet local : pas de mode');
  db().prepare("INSERT INTO dev_settings (key, value, updated_at) VALUES ('projets', ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value")
    .run(JSON.stringify({ projet: { repo: 'h/projet', defaultBranch: 'main', connectedAt: '2026-12-03' } }), '2026-12-03');
  const ok = await app.inject({ method: 'PUT', url: '/api/dev/projets/projet/publication', payload: { mode: 'main' } });
  assert.equal(ok.statusCode, 200, ok.body);
  const page = (await app.inject({ method: 'GET', url: '/api/dev/projets/projet' })).json();
  assert.equal(page.depot.publication, 'main');
  db().prepare("DELETE FROM dev_settings WHERE key = 'projets'").run();
});

test('le déploiement : réglé par projet (un serveur et une commande), la page le montre avec les serveurs, null le retire', async () => {
  const { createServeur, deleteServeur } = await import('../src/core/serveurs.ts');
  const page = async () => (await app.inject({ method: 'GET', url: '/api/dev/projets/projet' })).json();
  assert.equal((await page()).deploiement, null, 'aucun par défaut');
  const inconnu = await app.inject({ method: 'PUT', url: '/api/dev/projets/projet/deploiement', payload: { deploiement: { serveur: 9999, commande: 'x' } } });
  assert.equal(inconnu.statusCode, 400, 'un serveur qui n’existe pas');
  const serveur = createServeur({ name: 'nipo', host: '192.0.2.1', port: 22, username: 'hive', mode: 'auto' });
  const ok = await app.inject({ method: 'PUT', url: '/api/dev/projets/projet/deploiement', payload: { deploiement: { serveur: serveur.id, commande: 'cd ~/p && ./deploy.sh' } } });
  assert.equal(ok.statusCode, 200, ok.body);
  const vue = await page();
  assert.deepEqual(vue.deploiement, { serveur: serveur.id, commande: 'cd ~/p && ./deploy.sh' });
  assert.deepEqual(vue.serveurs, [{ id: serveur.id, name: 'nipo', mode: 'auto' }]);
  await app.inject({ method: 'PUT', url: '/api/dev/projets/projet/deploiement', payload: { deploiement: null } });
  assert.equal((await page()).deploiement, null);
  deleteServeur(serveur.id);
  // Le résultat d'un déploiement s'ajoute au bilan du ticket déjà rangé (ou le fait, s'il n'en avait pas).
  const ticket = t.creerTicket('projet', { titre: 'déployé' });
  t.completerBilan(ticket.id, '**Déploiement** sur nipo : réussi en 3 s.');
  assert.equal(t.getTicket(ticket.id)!.bilan, '**Déploiement** sur nipo : réussi en 3 s.');
  t.completerBilan(ticket.id, 'Et encore.');
  assert.equal(t.getTicket(ticket.id)!.bilan, '**Déploiement** sur nipo : réussi en 3 s.\n\nEt encore.');
  viderTickets();
});

test('l’advisor : coché ou décoché par projet (local ou relié à GitHub), la page du projet le montre', async () => {
  const page = async () => (await app.inject({ method: 'GET', url: '/api/dev/projets/projet' })).json();
  assert.equal((await page()).advisor, false, 'décoché par défaut');
  const coche = await app.inject({ method: 'PUT', url: '/api/dev/projets/projet/advisor', payload: { actif: true } });
  assert.equal(coche.statusCode, 200, coche.body);
  assert.deepEqual(coche.json(), { advisor: true });
  assert.equal((await page()).advisor, true);
  await app.inject({ method: 'PUT', url: '/api/dev/projets/projet/advisor', payload: { actif: false } });
  assert.equal((await page()).advisor, false);
  const inconnu = await app.inject({ method: 'PUT', url: '/api/dev/projets/inconnu/advisor', payload: { actif: true } });
  assert.equal(inconnu.statusCode, 404);
});

test('plus aucune activité : une question dans « À valider », sans réponse le ticket est bloqué et le suivant part', async () => {
  const { reglerInactivite } = await import('../harnais/claude-code/harnais.ts');
  const { listQuestions } = await import('../src/core/questions.ts');
  reglerInactivite(300, 400);
  try {
    const muet = t.creerTicket('projet', { titre: 'attendre' });
    const suivant = t.creerTicket('projet', { titre: 'suivant ticket-rien' });
    const run = await (await lancer('Traiter les tickets : tous')).done;
    assert.equal(run.status, 'termine', run.error ?? '');
    const bloque = t.getTicket(muet.id)!;
    assert.equal(bloque.statut, 'bloque');
    assert.match(bloque.question ?? '', /sans réponse au bout de 0 min : Claude Code ne faisait plus rien depuis/);
    assert.equal(t.getTicket(suivant.id)!.statut, 'fini', 'le ticket suivant a été traité');
    const question = listQuestions().find((q) => q.run_id === run.id);
    assert.ok(question, 'une question a été posée');
    assert.equal(question.status, 'annulee', 'sans réponse : fermée, plus rien n’attend dans « À valider »');
  } finally {
    reglerInactivite(10 * 60_000, 15 * 60_000);
  }
  viderTickets();
});

test('la vérification du projet après un ticket : son résultat sur le ticket, réussie ou non', async () => {
  const { choisirVerification } = await import('../src/core/projets.ts');
  try {
    choisirVerification('projet', 'echo "2 tests en échec"; exit 1');
    const rate = t.creerTicket('projet', { titre: 'ticket-fini rate' });
    await (await lancer('Traiter les tickets : tous')).done;
    const v1 = JSON.parse(t.getTicket(rate.id)!.verification!);
    assert.equal(t.getTicket(rate.id)!.statut, 'a_valider');
    assert.deepEqual([v1.ok, v1.code], [false, 1]);
    assert.match(v1.sortie, /2 tests en échec/);

    choisirVerification('projet', 'test -f fait.txt');
    const reussi = t.creerTicket('projet', { titre: 'ticket-fini reussi' });
    await (await lancer('Traiter les tickets : tous')).done;
    assert.equal(JSON.parse(t.getTicket(reussi.id)!.verification!).ok, true, 'vérifiée sur la branche du ticket');
    // Pas de commit (rien à changer) : pas de vérification.
    const rien = t.creerTicket('projet', { titre: 'ticket-rien' });
    await (await lancer('Traiter les tickets : tous')).done;
    assert.equal(t.getTicket(rien.id)!.verification, null);
  } finally {
    choisirVerification('projet', null);
  }
  viderTickets();
});
