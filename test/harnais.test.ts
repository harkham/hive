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
const { createNote, getNote, listNotes } = await import('../src/core/notes.ts');
const { listApprovals } = await import('../src/core/approvals.ts');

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

test('le carnet est dans le prompt, les outils tournent, la suppression attend une validation', async () => {
  const existing = createNote({ scope: 'global', title: 'Ville', content: 'J’habite à Nantes.', author: 'moi' });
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

  // Requête 1 : le carnet est dans le prompt système, les 5 outils sont déclarés.
  const first = fake.requests[0]!;
  assert.match(String(first.system), /J’habite à Nantes/);
  assert.equal(first.tools?.length, 5);
  // Requête 2 : la réponse de Claude (réflexion comprise) puis les deux tool_result dans un seul message.
  const second = fake.requests[1]!;
  assert.equal(second.messages.length, 3);
  const results = second.messages[2]!.content as Array<{ type: string; content: string }>;
  assert.equal(results.length, 2);
  assert.match(results[0]!.content, /Note n°\d+ créée/);
  assert.match(results[1]!.content, /Demande n°\d+ enregistrée/);

  // Effets : nouvelle note écrite par l'agent ; l'ancienne toujours là tant que la demande n'est pas acceptée.
  assert.ok(listNotes().some((n) => n.title === 'Café' && n.author === 'carnet'));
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
