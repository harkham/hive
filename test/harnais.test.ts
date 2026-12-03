// Teste la plateforme et le harnais de l'agent « carnet » avec un faux Claude : aucun appel à l'API, rien de facturé.
// Les réponses de Claude sont écrites à la main, tour par tour.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { before, test } from 'node:test';
import type { BetaMessage, ClaudeParams } from '../src/core/types.ts';

// Base de test jetable : à définir avant de charger la plateforme.
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-test-'));

const { loadAgents } = await import('../src/core/registry.ts');
const { startRun, acceptApproval } = await import('../src/core/runner.ts');
const { listEvents } = await import('../src/core/journal.ts');
const { adoptNote, createNote, getNote, listNotes, notesFor, updateNote } = await import('../src/core/notes.ts');
const { listApprovals } = await import('../src/core/approvals.ts');
const { setAgentToolSettings } = await import('../src/core/toolsources.ts');

type Block = Record<string, unknown>;
function reply(stop_reason: BetaMessage['stop_reason'], content: Block[]): BetaMessage {
  return {
    id: 'msg_test',
    type: 'message',
    role: 'assistant',
    model: 'claude-opus-5-5',
    content,
    stop_reason,
    stop_details: null,
    usage: { input_tokens: 1000, output_tokens: 200, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
  } as unknown as BetaMessage;
}

/** Un faux Claude qui renvoie les réponses prévues dans l'ordre et garde les requêtes reçues. */
function fakeClaude(script: BetaMessage[]) {
  const requests: ClaudeParams[] = [];
  return {
    requests,
    call: async (params: ClaudeParams) => {
      requests.push(structuredClone(params));
      const next = script.shift();
      if (!next) throw new Error('Le faux Claude n’a plus de réponse prévue');
      return next;
    },
  };
}

before(async () => {
  await loadAgents();
});

test('le carnet est dans le prompt, les outils tournent, une suppression réglée « avec ton accord » attend ta validation', async () => {
  // Par défaut, un outil s'exécute ; « avec ton accord » se choisit outil par outil (onglet Outils de l'agent).
  setAgentToolSettings('carnet', [{ key: 'harnais:carnet_supprimer', access: 'validation' }]);
  const existing = createNote({ scope: 'global', title: 'Ville', content: 'J’habite à Nantes.', author: 'moi', pinned: true });
  const unpinned = createNote({ scope: 'global', title: 'Recettes', content: 'Gratin dauphinois : pas de fromage.', author: 'moi' });
  const fake = fakeClaude([
    reply('tool_use', [
      { type: 'thinking', thinking: 'Je note la préférence.', signature: 'x' },
      { type: 'tool_use', id: 'tu_1', name: 'carnet_ecrire', input: { titre: 'Café', contenu: 'Préfère le café sans sucre.', portee: 'global' } },
      { type: 'tool_use', id: 'tu_2', name: 'carnet_supprimer', input: { id: existing.id, raison: 'test' } },
    ]),
    reply('end_turn', [{ type: 'text', text: 'C’est noté. Une suppression attend ta validation.' }]),
  ]);

  const { runId, done } = startRun('carnet', { trigger: 'test', task: 'Retiens que je bois mon café sans sucre.', claudeCall: fake.call });
  const run = await done;

  assert.equal(run.status, 'termine', run.error ?? '');
  assert.equal(run.result, 'C’est noté. Une suppression attend ta validation.');
  assert.equal(run.input_tokens, 2000);

  // Requête 1 : le carnet est dans le prompt système (la note épinglée en entier, l'autre par son titre),
  // les 5 outils sont déclarés, le prompt système et l'historique sont mis en cache.
  const first = fake.requests[0]!;
  const system = first.system as Array<{ type: 'text'; text: string; cache_control?: unknown }>;
  assert.match(system[0]!.text, /J’habite à Nantes/);
  assert.match(system[0]!.text, new RegExp(`n°${unpinned.id} « Recettes »`));
  assert.doesNotMatch(system[0]!.text, /Gratin/);
  assert.deepEqual(system.at(-1)!.cache_control, { type: 'ephemeral' });
  assert.deepEqual(first.cache_control, { type: 'ephemeral' });
  // Les 5 outils du harnais, plus tache_non_faite, donné à toute exécution hors chat.
  assert.equal(first.tools?.length, 6);
  // Requête 2 : la réponse de Claude (réflexion comprise) puis les deux tool_result dans un seul message.
  const second = fake.requests[1]!;
  assert.equal(second.messages.length, 3);
  const results = second.messages[2]!.content as Array<{ type: string; content: string }>;
  assert.equal(results.length, 2);
  assert.match(results[0]!.content, /Note n°\d+ créée/);
  assert.match(results[1]!.content, /Demande n°\d+ enregistrée/);

  // Effets : nouvelle note écrite par l'agent, non épinglée ; l'ancienne toujours là tant que la demande n'est pas acceptée.
  assert.ok(listNotes().some((n) => n.title === 'Café' && n.author === 'carnet' && !n.pinned));
  assert.ok(getNote(existing.id));
  const [approval] = listApprovals('en_attente');
  assert.equal(approval?.tool, 'carnet_supprimer');
  assert.equal(approval?.summary, `Supprimer la note n°${existing.id} « Ville » : test`);

  await acceptApproval(approval!.id);
  assert.equal(getNote(existing.id), undefined);

  const types = listEvents(runId).map((e) => e.type);
  assert.deepEqual(types, [
    'debut',
    'requete_claude',
    'reponse_claude',
    'appel_outil',
    'resultat_outil',
    'appel_outil',
    'validation',
    'resultat_outil',
    'requete_claude',
    'reponse_claude',
    'fin',
    'validation',
  ]);
  setAgentToolSettings('carnet', []);
});

test('par défaut, un outil s’exécute sans rien demander : l’activer, c’est l’autoriser', async () => {
  const note = createNote({ scope: 'global', title: 'Obsolète', content: 'x', author: 'moi' });
  const fake = fakeClaude([
    reply('tool_use', [{ type: 'tool_use', id: 'tu_1', name: 'carnet_supprimer', input: { id: note.id, raison: 'test' } }]),
    reply('end_turn', [{ type: 'text', text: 'Supprimée.' }]),
  ]);
  const run = await startRun('carnet', { trigger: 'test', task: 'Range', claudeCall: fake.call }).done;
  assert.equal(run.status, 'termine', run.error ?? '');
  assert.equal(getNote(note.id), undefined);
  assert.ok(!listApprovals('en_attente').some((a) => a.tool === 'carnet_supprimer'));
});

test('un agent qui n’a pas pu faire sa tâche le signale : l’exécution finit en erreur, avec sa raison et son compte rendu', async () => {
  const fake = fakeClaude([
    reply('tool_use', [{ type: 'tool_use', id: 'tu_1', name: 'tache_non_faite', input: { raison: 'Les recherches web ont toutes été refusées.' } }]),
    reply('end_turn', [{ type: 'text', text: 'Je n’ai rien pu chercher aujourd’hui : relance plus tard.' }]),
  ]);
  const { runId, done } = startRun('carnet', { trigger: 'planifie', task: 'Fais ma veille', claudeCall: fake.call });
  const run = await done;
  assert.equal(run.status, 'erreur');
  assert.equal(run.error, 'Tâche non faite : Les recherches web ont toutes été refusées.');
  assert.equal(run.result, 'Je n’ai rien pu chercher aujourd’hui : relance plus tard.');
  const events = listEvents(runId);
  assert.equal(events.at(-1)!.type, 'erreur');
  assert.ok(!events.some((e) => e.type === 'fin'));
});

test('adopter une note écrite par un agent : elle devient la tienne, épinglée, et entre en entier dans son prompt', () => {
  const note = createNote({ scope: 'agents', agents: ['carnet'], title: 'Ton à adopter', content: 'Tutoie l’utilisateur.', author: 'carnet' });
  assert.equal(note.pinned, false);
  assert.ok(!notesFor('carnet').forPrompt().includes('Tutoie l’utilisateur.'), 'non épinglée : seulement son titre');
  const adopted = adoptNote(note.id);
  assert.equal(adopted.author, 'moi');
  assert.equal(adopted.pinned, true);
  assert.deepEqual(adopted.agents, ['carnet'], 'elle garde ses lecteurs');
  assert.ok(notesFor('carnet').forPrompt().includes('Tutoie l’utilisateur.'));
});

test('en simulation, rien n’est écrit', async () => {
  const before = listNotes().length;
  const fake = fakeClaude([
    reply('tool_use', [{ type: 'tool_use', id: 'tu_1', name: 'carnet_ecrire', input: { titre: 'X', contenu: 'Y', portee: 'agent' } }]),
    reply('end_turn', [{ type: 'text', text: 'Fini.' }]),
  ]);
  const { done } = startRun('carnet', { trigger: 'test', task: 'Note X', dryRun: true, claudeCall: fake.call });
  const run = await done;
  assert.equal(run.status, 'termine');
  assert.equal(listNotes().length, before);
  const results = fake.requests[1]!.messages[2]!.content as Array<{ content: string }>;
  assert.match(results[0]!.content, /\[simulation\]/);
});

test('une erreur d’outil est renvoyée à Claude, un paramètre invalide aussi', async () => {
  const fake = fakeClaude([
    reply('tool_use', [
      { type: 'tool_use', id: 'tu_1', name: 'carnet_lire', input: { id: 999999 } },
      { type: 'tool_use', id: 'tu_2', name: 'carnet_lire', input: { id: 'pas un nombre' } },
      { type: 'tool_use', id: 'tu_3', name: 'outil_inexistant', input: {} },
    ]),
    reply('end_turn', [{ type: 'text', text: 'Rien trouvé.' }]),
  ]);
  const { done } = startRun('carnet', { trigger: 'test', task: 'Lis la note 999999', claudeCall: fake.call });
  assert.equal((await done).status, 'termine');
  const results = fake.requests[1]!.messages[2]!.content as Array<{ content: string; is_error?: boolean }>;
  assert.deepEqual(
    results.map((r) => r.is_error),
    [true, true, true],
  );
  assert.match(results[0]!.content, /introuvable/);
  assert.match(results[1]!.content, /Paramètres invalides/);
});

test('une erreur de l’API termine l’exécution en erreur avec le message', async () => {
  const { done } = startRun('carnet', {
    trigger: 'test',
    task: 'Bonjour',
    claudeCall: async () => {
      throw new Error('boum');
    },
  });
  const run = await done;
  assert.equal(run.status, 'erreur');
  assert.equal(run.error, 'boum');
});

test('le carnet dans le prompt : épinglées en entier, les autres par leur titre, une note trop longue aussi', () => {
  const agent = 'test-epingles';
  const rule = createNote({ scope: 'agents', agents: [agent], title: 'Règle', content: 'Toujours en euros.', author: 'moi', pinned: true });
  const learned = notesFor(agent).create({ title: 'Appris', content: 'Le relevé arrive le 3.', scope: 'agent' });
  const huge = createNote({ scope: 'agents', agents: [agent], title: 'Énorme', content: 'x'.repeat(25_000), author: 'moi', pinned: true });

  const prompt = notesFor(agent).forPrompt();
  assert.match(prompt, /<note id="\d+" titre="Règle"[^>]*>\nToujours en euros\.\n<\/note>/);
  assert.match(prompt, new RegExp(`n°${learned.id} « Appris » \\(lue par toi seul, par l'agent ${agent}`));
  assert.doesNotMatch(prompt, /Le relevé arrive/);
  // Épinglée mais au-delà du budget : elle passe dans les titres au lieu de disparaître.
  assert.match(prompt, new RegExp(`n°${huge.id} « Énorme » .*épinglée mais trop longue`));
  assert.doesNotMatch(prompt, /xxxxxxxxxx/);

  // Épingler depuis l'interface : la note passe en entier au prompt suivant.
  updateNote(learned.id, { pinned: true });
  assert.match(notesFor(agent).forPrompt(), /Le relevé arrive le 3\./);
  assert.equal(getNote(rule.id)?.pinned, true);
});

test('une note lue par certains agents seulement : les autres ne la voient pas', () => {
  const banque = createNote({
    scope: 'agents',
    agents: ['depenses', 'impots'],
    title: 'Banque',
    content: 'Compte courant chez Boursorama.',
    author: 'moi',
    pinned: true,
  });
  assert.deepEqual(banque.agents, ['depenses', 'impots']);

  assert.match(notesFor('depenses').forPrompt(), /lue-par="toi et impots"[^>]*>\nCompte courant chez Boursorama/);
  assert.match(notesFor('impots').forPrompt(), /Boursorama/);
  // L'agent mails ne la reçoit pas, ne la trouve pas en cherchant et ne peut pas la lire par son id.
  const mails = notesFor('mails');
  assert.doesNotMatch(mails.forPrompt(), /Banque|Boursorama/);
  assert.equal(mails.search('Boursorama').length, 0);
  assert.equal(mails.get(banque.id), undefined);
  assert.throws(() => mails.remove(banque.id), /introuvable/);

  // Une note écrite par un agent pour lui seul.
  const own = notesFor('mails').create({ title: 'Newsletter', content: 'À ignorer.', scope: 'agent' });
  assert.deepEqual([own.scope, own.agents], ['agents', ['mails']]);

  // Repasser une note à tous les agents vide la liste ; une liste vide pour « certains agents » est refusée.
  assert.deepEqual(updateNote(banque.id, { scope: 'global' }).agents, []);
  assert.match(notesFor('mails').forPrompt(), /Boursorama/);
  assert.throws(() => updateNote(banque.id, { scope: 'agents', agents: [] }), /au moins un agent/);
  assert.equal(getNote(banque.id)?.scope, 'global');
});
