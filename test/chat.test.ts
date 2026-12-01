// Teste le paquet Web et le chat principal (agent « hive ») avec un faux Claude : aucun appel à l'API.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { before, test } from 'node:test';
import type { BetaMessage, ClaudeParams } from '../src/core/types.ts';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-chat-'));

const { loadAgents } = await import('../src/core/registry.ts');
const { startRun } = await import('../src/core/runner.ts');
const { listEvents } = await import('../src/core/journal.ts');
const { createConversation, conversationFor } = await import('../src/core/conversations.ts');
const { childRuns, conversationRuns } = await import('../src/core/runs.ts');
const { toToolDefinition } = await import('../src/core/tools.ts');
const { costUsd } = await import('../src/core/cost.ts');
const { webFetch, webSearch } = await import('../src/tools/web.ts');

type Block = Record<string, unknown>;
function reply(stop_reason: BetaMessage['stop_reason'], content: Block[], usage: Record<string, unknown> = {}): BetaMessage {
  return {
    id: 'msg_test',
    type: 'message',
    role: 'assistant',
    model: 'claude-opus-5-5',
    content,
    stop_reason,
    stop_details: null,
    usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, ...usage },
  } as unknown as BetaMessage;
}

/** Un faux Claude partagé par l'agent du chat et les agents à qui il confie des tâches (les appels sont dans l'ordre). */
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

test('web : définis selon le modèle, exécutés par l’API (pas par Hive), recherches comptées dans le coût', async () => {
  assert.deepEqual(toToolDefinition(webSearch, 'claude-opus-5-5'), { type: 'web_search_20260209', name: 'web_search', max_uses: 5 });
  assert.equal((toToolDefinition(webSearch, 'claude-haiku-5-5') as { type: string }).type, 'web_search_20250305');
  assert.equal((toToolDefinition(webFetch, 'claude-haiku-5-5') as { type: string }).type, 'web_fetch_20250910');
  assert.equal(costUsd('claude-opus-5-5', { input_tokens: 0, output_tokens: 0, server_tool_use: { web_search_requests: 3 } }), 0.03);

  // Une réponse qui contient une recherche faite par l'API et un texte qui la cite.
  const fake = fakeClaude([
    reply(
      'end_turn',
      [
        { type: 'server_tool_use', id: 'srvtoolu_1', name: 'web_search', input: { query: 'météo Grenoble' } },
        {
          type: 'web_search_tool_result',
          tool_use_id: 'srvtoolu_1',
          content: [{ type: 'web_search_result', title: 'Météo Grenoble', url: 'https://meteo.example/grenoble', encrypted_content: 'x' }],
        },
        {
          type: 'text',
          text: 'Il fera beau demain.',
          citations: [{ type: 'web_search_result_location', url: 'https://meteo.example/grenoble', title: 'Météo Grenoble', cited_text: '…' }],
        },
      ],
      { server_tool_use: { web_search_requests: 1 } },
    ),
  ]);
  const { runId, done } = startRun('hive', { trigger: 'test', task: 'Quel temps demain ?', claudeCall: fake.call });
  const run = await done;
  assert.equal(run.status, 'termine', run.error ?? '');
  assert.equal(run.result, 'Il fera beau demain.\n\nSources :\n- [Météo Grenoble](https://meteo.example/grenoble)');
  // Le chat déclare le web et les autres agents ; la recherche n'est pas exécutée par Hive.
  const types = (fake.requests[0]!.tools ?? []).map((t) => ('type' in t && t.type ? t.type : t.name));
  assert.ok(types.includes('web_search_20260209') && types.includes('agent_carnet'), types.join(', '));
  assert.ok(!types.includes('agent_hive'));
  assert.equal(listEvents(runId).filter((e) => e.type === 'appel_outil').length, 0);
  assert.ok(Math.abs(run.cost_usd - (0.01 + (100 * 4 + 20 * 20) / 1_000_000)) < 1e-9);
});

test('le chat garde la conversation et confie une tâche à un autre agent', async () => {
  const conversation = createConversation('hive', 'Où est-ce que j’habite ?');
  const fake = fakeClaude([
    reply('tool_use', [{ type: 'tool_use', id: 'tu_1', name: 'agent_carnet', input: { tache: 'Où habite l’utilisateur ?' } }]),
    reply('end_turn', [{ type: 'text', text: 'À Nantes.' }]), // l'agent carnet
    reply('end_turn', [{ type: 'text', text: 'Tu habites à Nantes, d’après Carnet.' }]),
  ]);
  const { runId, done } = startRun('hive', { trigger: 'chat', task: 'Où est-ce que j’habite ?', conversationId: conversation.id, claudeCall: fake.call });
  const run = await done;
  assert.equal(run.status, 'termine', run.error ?? '');
  assert.equal(run.result, 'Tu habites à Nantes, d’après Carnet.');
  assert.equal(run.conversation_id, conversation.id);

  // La tâche confiée : une exécution de carnet, lancée par un autre agent, rattachée au message du chat.
  const [child] = childRuns(runId);
  assert.deepEqual([child?.agent_id, child?.trigger, child?.task, child?.status], ['carnet', 'agent', 'Où habite l’utilisateur ?', 'termine']);
  assert.equal(fake.requests[1]!.messages[0]!.content, 'Où habite l’utilisateur ?');
  const toolResult = fake.requests[2]!.messages[2]!.content as Array<{ content: string }>;
  assert.equal(toolResult[0]!.content, 'À Nantes.');
  assert.ok(listEvents(runId).some((e) => e.type === 'sous_execution' && (e.data as { runId: number }).runId === child!.id));

  // Toute la conversation est gardée (question, appel d'outil, résultat, réponse) et revient au message suivant.
  assert.equal(conversationFor(conversation.id).history.length, 4);
  const next = fakeClaude([reply('end_turn', [{ type: 'text', text: 'Avec plaisir.' }])]);
  await startRun('hive', { trigger: 'chat', task: 'Merci !', conversationId: conversation.id, claudeCall: next.call }).done;
  const sent = next.requests[0]!.messages;
  assert.equal(sent.length, 5);
  assert.equal(sent[0]!.content, 'Où est-ce que j’habite ?');
  assert.equal(sent[4]!.content, 'Merci !');
  // Le prompt système et les outils peuvent avoir changé depuis le message précédent (date, carnet, agents) :
  // l'API doit écarter les réflexions devenues invalides au lieu de refuser la requête.
  assert.deepEqual(next.requests[0]!.thinking, { type: 'adaptive', display: 'summarized', block_binding: { prefix_mismatch_behavior: 'drop_block' } });
  assert.ok(next.requests[0]!.betas?.includes('thinking-binding-controls-2026-08-01'));
  assert.equal(conversationRuns(conversation.id).length, 2);
  assert.equal(conversationFor(conversation.id).history.length, 6);
});

test('en simulation, la tâche confiée est aussi en simulation ; une réponse en erreur ne touche pas à l’historique', async () => {
  const conversation = createConversation('hive', 'Range le carnet');
  const fake = fakeClaude([
    reply('tool_use', [{ type: 'tool_use', id: 'tu_1', name: 'agent_carnet', input: { tache: 'Range le carnet' } }]),
    reply('end_turn', [{ type: 'text', text: 'Rien à ranger.' }]),
    reply('end_turn', [{ type: 'text', text: 'Carnet dit qu’il n’y a rien à ranger.' }]),
  ]);
  const { runId, done } = startRun('hive', { trigger: 'chat', task: 'Range le carnet', conversationId: conversation.id, dryRun: true, claudeCall: fake.call });
  assert.equal((await done).status, 'termine');
  assert.equal(childRuns(runId)[0]?.dry_run, 1);
  const saved = conversationFor(conversation.id).history.length;

  const failing = await startRun('hive', {
    trigger: 'chat',
    task: 'Et maintenant ?',
    conversationId: conversation.id,
    claudeCall: async () => {
      throw new Error('boum');
    },
  }).done;
  assert.equal(failing.status, 'erreur');
  assert.equal(conversationFor(conversation.id).history.length, saved);
});
