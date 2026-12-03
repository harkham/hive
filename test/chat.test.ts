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
const { attachmentsOf, checkFiles, deleteConversationFiles, kindOf, uploadFiles } = await import('../src/core/attachments.ts');
const { API_KEY_SECRET } = await import('../src/core/anthropic.ts');
const { setSecret } = await import('../src/core/vault.ts');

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

/**
 * Une réponse de l'API telle qu'elle arrive en flux (le chat lit ses réponses ainsi) : des événements SSE, bloc par bloc.
 * Avec pause, chaque texte arrive en deux morceaux, et le second attend la promesse.
 */
function sseOf(message: Record<string, any>, pause?: Promise<void>): Response {
  const events: Array<Record<string, unknown> | 'pause'> = [
    { type: 'message_start', message: { ...message, content: [], stop_reason: null, stop_sequence: null } },
  ];
  (message.content as Block[]).forEach((block, index) => {
    if (block.type === 'text') {
      const text = String(block.text);
      const cut = pause ? text.indexOf(' ', text.length / 2) : text.length;
      events.push({ type: 'content_block_start', index, content_block: { type: 'text', text: '' } });
      events.push({ type: 'content_block_delta', index, delta: { type: 'text_delta', text: text.slice(0, cut) } });
      if (pause) events.push('pause', { type: 'content_block_delta', index, delta: { type: 'text_delta', text: text.slice(cut) } });
    } else {
      events.push({ type: 'content_block_start', index, content_block: { ...block, input: {} } });
      events.push({ type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } });
    }
    events.push({ type: 'content_block_stop', index });
  });
  events.push(
    { type: 'message_delta', delta: { stop_reason: message.stop_reason, stop_sequence: null }, usage: { output_tokens: message.usage.output_tokens } },
    { type: 'message_stop' },
  );
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      for (const event of events) {
        if (event === 'pause') await pause;
        else controller.enqueue(encoder.encode(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`));
      }
      controller.close();
    },
  });
  return new Response(body, { headers: { 'content-type': 'text/event-stream', 'request-id': 'req_flux' } });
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
  // Dans le chat, un échec se dit dans la réponse : pas d'outil tache_non_faite. La tâche confiée, elle, l'a.
  const noms = (i: number) => (fake.requests[i]!.tools ?? []).map((t) => (t as { name: string }).name);
  assert.ok(!noms(0).includes('tache_non_faite'));
  assert.ok(noms(1).includes('tache_non_faite'));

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

test('une tâche confiée et déclarée non faite : l’agent qui l’a confiée reçoit l’erreur avec le compte rendu', async () => {
  const conversation = createConversation('hive', 'Où est-ce que j’habite ?');
  const fake = fakeClaude([
    reply('tool_use', [{ type: 'tool_use', id: 'tu_1', name: 'agent_carnet', input: { tache: 'Où habite l’utilisateur ?' } }]),
    reply('tool_use', [{ type: 'tool_use', id: 'tu_2', name: 'tache_non_faite', input: { raison: 'Aucune note sur son adresse.' } }]), // l'agent carnet
    reply('end_turn', [{ type: 'text', text: 'Je n’ai trouvé aucune note qui parle de son adresse.' }]),
    reply('end_turn', [{ type: 'text', text: 'Carnet ne sait pas où tu habites.' }]),
  ]);
  const { runId, done } = startRun('hive', { trigger: 'chat', task: 'Où est-ce que j’habite ?', conversationId: conversation.id, claudeCall: fake.call });
  assert.equal((await done).status, 'termine');
  const [child] = childRuns(runId);
  assert.deepEqual([child?.status, child?.error], ['erreur', 'Tâche non faite : Aucune note sur son adresse.']);
  const toolResult = fake.requests[3]!.messages[2]!.content as Array<{ content: string; is_error?: boolean }>;
  assert.equal(toolResult[0]!.is_error, true);
  assert.match(toolResult[0]!.content, /Aucune note sur son adresse\.[\s\S]*Son compte rendu :\nJe n’ai trouvé aucune note/);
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

test('pièces jointes : types pris en charge, et refus avant tout envoi', () => {
  assert.deepEqual(kindOf('photo.jpg', 'image/jpeg'), { kind: 'image', mediaType: 'image/jpeg' });
  assert.deepEqual(kindOf('Facture.PDF', ''), { kind: 'document', mediaType: 'application/pdf' });
  // Un bloc document n'accepte que du PDF ou du text/plain : un .csv ou un .md part en text/plain.
  assert.deepEqual(kindOf('prix.csv', 'text/csv'), { kind: 'document', mediaType: 'text/plain' });
  assert.deepEqual(kindOf('notes.md', ''), { kind: 'document', mediaType: 'text/plain' });
  assert.equal(kindOf('rapport.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'), null);
  assert.equal(kindOf('photo.heic', 'image/heic'), null);

  const file = (name: string, size = 10) => ({ name, type: '', data: Buffer.alloc(size, 1) });
  const refused = (pattern: RegExp) => (error: Error & { statusCode?: number }) => error.statusCode === 400 && pattern.test(error.message);
  assert.throws(() => checkFiles([file('rapport.docx')]), refused(/type non pris en charge/));
  assert.throws(() => checkFiles([file('vide.txt', 0)]), refused(/vide/));
  assert.throws(() => checkFiles(Array.from({ length: 11 }, (_, i) => file(`${i}.txt`))), refused(/10 fichiers/));
  assert.throws(() => checkFiles([file('gros.pdf', 21 * 1024 * 1024)]), refused(/trop lourds/));
  checkFiles([file('photo.png'), file('notes.txt')]);
});

test('le chat joint les fichiers au message par leur file_id, et ils restent dans l’historique', async () => {
  const conversation = createConversation('hive', 'Que dit ce billet ?');
  const files = [
    { fileId: 'file_img', name: 'photo.png', mediaType: 'image/png', kind: 'image' as const, size: 1200 },
    { fileId: 'file_pdf', name: 'billet.pdf', mediaType: 'application/pdf', kind: 'document' as const, size: 50_000 },
  ];
  const fake = fakeClaude([reply('end_turn', [{ type: 'text', text: 'Un billet Paris–Lyon.' }])]);
  const { runId, done } = startRun('hive', {
    trigger: 'chat',
    task: 'Que dit ce billet ?',
    conversationId: conversation.id,
    attachments: files,
    claudeCall: fake.call,
  });
  assert.equal((await done).status, 'termine');
  // Les fichiers d'abord, puis le texte.
  assert.deepEqual(fake.requests[0]!.messages.at(-1)!.content, [
    { type: 'image', source: { type: 'file', file_id: 'file_img' } },
    { type: 'document', source: { type: 'file', file_id: 'file_pdf' }, title: 'billet.pdf' },
    { type: 'text', text: 'Que dit ce billet ?' },
  ]);
  assert.deepEqual(attachmentsOf(runId), files);
  const debut = listEvents(runId).find((e) => e.type === 'debut')!;
  assert.deepEqual((debut.data as { attachments: string[] }).attachments, ['photo.png', 'billet.pdf']);

  // Message suivant, sans fichier : son texte seul, et les fichiers toujours dans l'historique renvoyé.
  const next = fakeClaude([reply('end_turn', [{ type: 'text', text: 'Le 12 décembre.' }])]);
  const second = startRun('hive', { trigger: 'chat', task: 'Pour quelle date ?', conversationId: conversation.id, claudeCall: next.call });
  await second.done;
  const sent = next.requests[0]!.messages;
  assert.equal((sent[0]!.content as unknown[]).length, 3);
  assert.equal(sent.at(-1)!.content, 'Pour quelle date ?');
  assert.deepEqual(attachmentsOf(second.runId), []);
});

test('API Files simulée : .csv envoyé en text/plain, rien ne reste si un envoi échoue, fichiers supprimés avec la conversation', async () => {
  setSecret(API_KEY_SECRET, 'sk-ant-test-fichiers');
  const calls: Array<{ method: string; path: string; name?: string; type?: string }> = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = init?.method ?? 'GET';
    if (method === 'POST' && url.pathname === '/v1/files') {
      const file = (init!.body as FormData).get('file') as File;
      calls.push({ method, path: url.pathname, name: file.name, type: file.type });
      if (file.name === 'casse.pdf') {
        return Response.json({ type: 'error', error: { type: 'invalid_request_error', message: 'fichier refusé' } }, { status: 400 });
      }
      const id = `file_${calls.filter((c) => c.method === 'POST').length}`;
      return Response.json({ id, type: 'file', filename: file.name, mime_type: file.type, size_bytes: file.size, created_at: '2026-12-01T00:00:00Z', downloadable: false });
    }
    if (method === 'DELETE' && url.pathname.startsWith('/v1/files/')) {
      calls.push({ method, path: url.pathname });
      return Response.json({ id: url.pathname.split('/').pop(), type: 'file_deleted' });
    }
    throw new Error(`Appel inattendu : ${method} ${url}`);
  }) as typeof fetch;
  try {
    const uploaded = await uploadFiles([
      { name: 'prix.csv', type: 'text/csv', data: Buffer.from('date;prix\n2026-12-12;39\n') },
      { name: 'photo.png', type: 'image/png', data: Buffer.from([137, 80, 78, 71]) },
    ]);
    assert.deepEqual(
      calls.map((c) => [c.name, c.type]),
      [
        ['prix.csv', 'text/plain'],
        ['photo.png', 'image/png'],
      ],
    );
    assert.deepEqual(
      uploaded.map((a) => [a.fileId, a.kind, a.mediaType]),
      [
        ['file_1', 'document', 'text/plain'],
        ['file_2', 'image', 'image/png'],
      ],
    );

    // Le deuxième envoi échoue : le premier est supprimé, l'erreur remonte.
    calls.length = 0;
    await assert.rejects(uploadFiles([
      { name: 'ok.txt', type: 'text/plain', data: Buffer.from('ok') },
      { name: 'casse.pdf', type: 'application/pdf', data: Buffer.from('%PDF') },
    ]));
    assert.deepEqual(calls.map((c) => c.method), ['POST', 'POST', 'DELETE']);
    assert.equal(calls[2]!.path, '/v1/files/file_1');

    // Supprimer la conversation supprime ses fichiers chez Anthropic, y compris ceux d'un message en erreur.
    calls.length = 0;
    const conversation = createConversation('hive', 'Regarde ça');
    const failing = startRun('hive', {
      trigger: 'chat',
      task: 'Regarde ça',
      conversationId: conversation.id,
      attachments: uploaded,
      claudeCall: async () => {
        throw new Error('boum');
      },
    });
    assert.equal((await failing.done).status, 'erreur');
    await deleteConversationFiles(conversation.id);
    assert.deepEqual(calls.map((c) => `${c.method} ${c.path}`).sort(), ['DELETE /v1/files/file_1', 'DELETE /v1/files/file_2']);
    assert.deepEqual(attachmentsOf(failing.runId), []);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('routes du chat : fichier refusé ou conversation occupée, rien n’est envoyé ; un PDF de 2 Mo passe et s’affiche', async () => {
  const { default: Fastify } = await import('fastify');
  const { registerChatApi } = await import('../src/api-chat.ts');
  const { getRun } = await import('../src/core/runs.ts');
  const app = Fastify();
  await registerChatApi(app);
  setSecret(API_KEY_SECRET, 'sk-ant-test-routes'); // une autre clé : un client neuf, qui prend le fetch simulé ci-dessous
  const uploads: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (init?.method === 'POST' && url.pathname === '/v1/files') {
      const file = (init.body as FormData).get('file') as File;
      uploads.push(file.name);
      return Response.json({ id: `file_r${uploads.length}`, type: 'file', filename: file.name, mime_type: file.type, size_bytes: file.size, created_at: '2026-12-01T00:00:00Z', downloadable: false });
    }
    if (url.pathname.startsWith('/v1/files/')) return Response.json({ id: url.pathname.split('/').pop(), type: 'file_deleted' });
    // Pas de vrai Claude ici : la réponse se termine en erreur, ce qui suffit pour ce test.
    if (url.pathname === '/v1/messages') {
      return Response.json({ type: 'error', error: { type: 'invalid_request_error', message: 'pas de vrai Claude ici' } }, { status: 400 });
    }
    throw new Error(`Appel inattendu : ${url}`);
  }) as typeof fetch;
  const b64 = (text: string) => Buffer.from(text).toString('base64');
  try {
    let res = await app.inject({ method: 'POST', url: '/api/conversations', payload: { message: 'Lis ça', files: [{ name: 'rapport.docx', type: '', data: b64('x') }] } });
    assert.equal(res.statusCode, 400);
    assert.match(res.json().message, /type non pris en charge/); // sans le gestionnaire d'erreurs du serveur : message, pas error
    assert.equal(uploads.length, 0);

    // Une réponse en cours : 409 avant d'envoyer quoi que ce soit.
    const conversation = createConversation('hive', 'Une longue question');
    let release!: () => void;
    const busy = startRun('hive', {
      trigger: 'chat',
      task: 'Une longue question',
      conversationId: conversation.id,
      claudeCall: () => new Promise((_, reject) => (release = () => reject(new Error('fini')))),
    });
    res = await app.inject({
      method: 'POST',
      url: `/api/conversations/${conversation.id}/messages`,
      payload: { message: 'Et ça ?', files: [{ name: 'a.txt', type: 'text/plain', data: b64('a') }] },
    });
    assert.equal(res.statusCode, 409);
    assert.equal(uploads.length, 0);
    release();
    await busy.done;

    // 2 Mo : au-delà de la limite par défaut de Fastify (1 Mo), en deçà de celle des routes du chat.
    const size = 2 * 1024 * 1024;
    res = await app.inject({
      method: 'POST',
      url: `/api/conversations/${conversation.id}/messages`,
      payload: { message: 'Lis ce PDF', files: [{ name: 'gros.pdf', type: 'application/pdf', data: Buffer.alloc(size, 1).toString('base64') }] },
    });
    assert.equal(res.statusCode, 200, res.body);
    assert.deepEqual(uploads, ['gros.pdf']);
    const { runId } = res.json() as { runId: number };
    while (getRun(runId)!.status === 'en_cours') await new Promise((resolve) => setTimeout(resolve, 20));
    res = await app.inject({ method: 'GET', url: `/api/conversations/${conversation.id}` });
    assert.deepEqual(res.json().messages.at(-1).attachments, [{ name: 'gros.pdf', kind: 'document', size }]);
  } finally {
    globalThis.fetch = realFetch;
    await app.close();
  }
});

test('« Discuter » : le rapport est joint tant que la conversation n’a pas d’historique, même après un premier échec', async () => {
  // Un rapport : une exécution de Carnet terminée avec un résultat.
  const report = await startRun('carnet', {
    trigger: 'test',
    task: 'Fais le point sur le carnet',
    claudeCall: fakeClaude([reply('end_turn', [{ type: 'text', text: 'Trois notes, dont une en double.' }])]).call,
  }).done;
  assert.equal(report.status, 'termine');
  const conversation = createConversation('hive', 'Laquelle est en double ?', report.id);
  assert.equal(conversationFor(conversation.id).about?.report, 'Trois notes, dont une en double.');

  // Le premier message échoue : rien n'est gardé, le rapport sera joint de nouveau.
  const failing = await startRun('hive', {
    trigger: 'chat',
    task: 'Laquelle est en double ?',
    conversationId: conversation.id,
    claudeCall: async () => {
      throw new Error('boum');
    },
  }).done;
  assert.equal(failing.status, 'erreur');

  const fake = fakeClaude([reply('end_turn', [{ type: 'text', text: 'La note « Ville ».' }]), reply('end_turn', [{ type: 'text', text: 'Oui.' }])]);
  const ask = (task: string) => startRun('hive', { trigger: 'chat', task, conversationId: conversation.id, claudeCall: fake.call }).done;
  assert.equal((await ask('Laquelle est en double ?')).status, 'termine');
  const first = fake.requests[0]!.messages[0]!.content as Array<Record<string, any>>;
  assert.equal(first[0]!.type, 'document');
  assert.deepEqual(first[0]!.source, { type: 'text', media_type: 'text/plain', data: 'Trois notes, dont une en double.' });
  assert.equal(first[0]!.title, `Rapport de Carnet (exécution n°${report.id})`);
  assert.match(first[0]!.context, /Fais le point sur le carnet/);
  assert.deepEqual(first.at(-1), { type: 'text', text: 'Laquelle est en double ?' });

  // Message suivant : le rapport est dans l'historique, il n'est pas joint une deuxième fois.
  assert.equal((await ask('Tu es sûr ?')).status, 'termine');
  const second = fake.requests[1]!.messages;
  assert.equal((second[0]!.content as Array<Record<string, any>>)[0]!.type, 'document');
  assert.equal(second.at(-1)!.content, 'Tu es sûr ?');
});

test('route « Discuter » : une exécution inconnue ou sans rapport est refusée, rien n’est créé', async () => {
  const { default: Fastify } = await import('fastify');
  const { registerChatApi } = await import('../src/api-chat.ts');
  const { listConversations } = await import('../src/core/conversations.ts');
  const app = Fastify();
  await registerChatApi(app);
  const failed = await startRun('carnet', {
    trigger: 'test',
    task: 'x',
    claudeCall: async () => {
      throw new Error('boum');
    },
  }).done;
  const before = listConversations().length;
  let res = await app.inject({ method: 'POST', url: '/api/conversations', payload: { message: 'Et alors ?', aboutRunId: 999_999 } });
  assert.equal(res.statusCode, 404);
  res = await app.inject({ method: 'POST', url: '/api/conversations', payload: { message: 'Et alors ?', aboutRunId: failed.id } });
  assert.equal(res.statusCode, 400);
  assert.match(res.json().message, /n’a pas de rapport/);
  assert.equal(listConversations().length, before);
});

test('conversation vocale : le message gardé reste ce qui a été dit, la requête porte la consigne de réponse parlée et un effort faible', async () => {
  const { default: Fastify } = await import('fastify');
  const { registerChatApi, VOICE_NOTE } = await import('../src/api-chat.ts');
  const { getRun } = await import('../src/core/runs.ts');
  const app = Fastify();
  await registerChatApi(app);
  setSecret(API_KEY_SECRET, 'sk-ant-test-voix'); // une autre clé : un client neuf, qui prend le fetch simulé ci-dessous
  const sent: Array<{ messages: Array<{ content: unknown }>; output_config: { effort: string } }> = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.pathname === '/v1/messages') {
      sent.push(JSON.parse(String(init?.body)));
      return sseOf({
        id: 'msg_voix',
        type: 'message',
        role: 'assistant',
        model: 'claude-opus-5-5',
        content: [{ type: 'text', text: 'Il fait beau.' }],
        stop_reason: 'end_turn',
        stop_sequence: null,
        usage: { input_tokens: 5, output_tokens: 3 },
      });
    }
    throw new Error(`Appel inattendu : ${url}`);
  }) as typeof fetch;
  try {
    const res = await app.inject({ method: 'POST', url: '/api/conversations', payload: { message: 'Quel temps fait-il ?', voice: true } });
    assert.equal(res.statusCode, 200);
    const { id, runId } = res.json() as { id: number; runId: number };
    for (let i = 0; i < 50 && getRun(runId)!.status === 'en_cours'; i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(getRun(runId)!.status, 'termine');
    assert.equal(getRun(runId)!.task, 'Quel temps fait-il ?');
    assert.equal(sent[0]!.messages.at(-1)!.content, `Quel temps fait-il ?\n\n${VOICE_NOTE}`);
    assert.equal(sent[0]!.output_config.effort, 'low');

    // Un message tapé ensuite, dans la même conversation : sans la consigne, avec l'effort réglé pour l'agent.
    const next = await app.inject({ method: 'POST', url: `/api/conversations/${id}/messages`, payload: { message: 'Et demain ?' } });
    const nextRun = (next.json() as { runId: number }).runId;
    for (let i = 0; i < 50 && getRun(nextRun)!.status === 'en_cours'; i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(sent[1]!.messages.at(-1)!.content, 'Et demain ?');
    assert.equal(sent[1]!.output_config.effort, 'medium');
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('personnalité de Hive : l’écrite dans le prompt système, l’orale avec la consigne vocale, gardées par les Réglages', async () => {
  const { default: Fastify } = await import('fastify');
  const { registerChatApi, VOICE_NOTE } = await import('../src/api-chat.ts');
  const { getRun } = await import('../src/core/runs.ts');
  const app = Fastify();
  await registerChatApi(app);
  setSecret(API_KEY_SECRET, 'sk-ant-test-personnalite');
  const sent: Array<{ system: Array<{ text: string }>; messages: Array<{ content: unknown }> }> = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.pathname !== '/v1/messages') throw new Error(`Appel inattendu : ${url}`);
    sent.push(JSON.parse(String(init?.body)));
    return sseOf({
      id: 'msg_personnalite',
      type: 'message',
      role: 'assistant',
      model: 'claude-opus-5-5',
      content: [{ type: 'text', text: 'D’accord.' }],
      stop_reason: 'end_turn',
      stop_sequence: null,
      usage: { input_tokens: 5, output_tokens: 3 },
    });
  }) as typeof fetch;
  const ask = async (message: string, voice: boolean) => {
    const res = await app.inject({ method: 'POST', url: '/api/conversations', payload: { message, voice } });
    const { runId } = res.json() as { runId: number };
    for (let i = 0; i < 50 && getRun(runId)!.status === 'en_cours'; i++) await new Promise((r) => setTimeout(r, 20));
    return sent.at(-1)!;
  };
  try {
    // Rien de réglé : ni section dans le prompt, ni ajout à la consigne.
    assert.deepEqual((await app.inject({ method: 'GET', url: '/api/chat/personnalite' })).json(), { ecrit: '', oral: '' });
    let request = await ask('Bonjour', true);
    assert.doesNotMatch(request.system[0]!.text, /Ta personnalité/);
    assert.equal(request.messages.at(-1)!.content, `Bonjour\n\n${VOICE_NOTE}`);

    const saved = await app.inject({
      method: 'PUT',
      url: '/api/chat/personnalite',
      payload: { ecrit: '  Pince-sans-rire, jamais au détriment de la réponse.  ', oral: 'Comme un majordome, en une phrase.' },
    });
    assert.deepEqual(saved.json(), { ecrit: 'Pince-sans-rire, jamais au détriment de la réponse.', oral: 'Comme un majordome, en une phrase.' });

    request = await ask('Quel jour sommes-nous ?', false);
    assert.match(request.system[0]!.text, /## Ta personnalité à l'écrit\nPince-sans-rire, jamais au détriment de la réponse\.\n\(.*En conversation vocale, suis plutôt la consigne jointe au message\.\)/);
    assert.equal(request.messages.at(-1)!.content, 'Quel jour sommes-nous ?');

    request = await ask('Et demain ?', true);
    assert.equal(
      request.messages.at(-1)!.content,
      `Et demain ?\n\n${VOICE_NOTE}\n(Ta personnalité à l’oral, qui passe avant ces consignes si elle les contredit : Comme un majordome, en une phrase.)`,
    );

    // Trop long : refusé, rien ne change.
    const refused = await app.inject({ method: 'PUT', url: '/api/chat/personnalite', payload: { ecrit: 'x'.repeat(2001) } });
    assert.notEqual(refused.statusCode, 200);
    assert.equal(((await app.inject({ method: 'GET', url: '/api/chat/personnalite' })).json() as { oral: string }).oral, 'Comme un majordome, en une phrase.');
  } finally {
    globalThis.fetch = realFetch;
    await app.inject({ method: 'PUT', url: '/api/chat/personnalite', payload: {} });
  }
});

test('tâches confiées dans la même réponse : en même temps pour deux agents, l’une après l’autre pour le même', async () => {
  const { createAgent } = await import('../src/core/registry.ts');
  await createAgent({ id: 'coach', name: 'Coach', description: 'Analyse les courses.', harness: 'modele', instructions: 'Analyse.' });
  const run = async (calls: Array<{ name: string; tache: string }>) => {
    let inFlight = 0;
    let maxInFlight = 0;
    const claudeCall = async (params: ClaudeParams) => {
      const first = params.messages[0]!.content;
      if (first === 'Fais tout ça') {
        if (params.messages.length === 1) {
          return reply('tool_use', calls.map((c, i) => ({ type: 'tool_use', id: `tu_${i}`, name: c.name, input: { tache: c.tache } })));
        }
        return reply('end_turn', [{ type: 'text', text: 'Fait.' }]);
      }
      // Une tâche confiée : elle prend un peu de temps, on compte celles qui tournent en même temps.
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 60));
      inFlight--;
      return reply('end_turn', [{ type: 'text', text: `Fini : ${String(first)}` }]);
    };
    const parent = await startRun('hive', { trigger: 'manuel', task: 'Fais tout ça', claudeCall }).done;
    assert.equal(parent.status, 'termine', parent.error ?? '');
    return { maxInFlight, children: childRuns(parent.id).map((c) => [c.agent_id, c.task, c.status]) };
  };

  const two = await run([
    { name: 'agent_carnet', tache: 'Tâche A' },
    { name: 'agent_coach', tache: 'Tâche B' },
  ]);
  assert.equal(two.maxInFlight, 2, 'deux agents différents : en même temps');
  assert.deepEqual(two.children.sort(), [
    ['carnet', 'Tâche A', 'termine'],
    ['coach', 'Tâche B', 'termine'],
  ]);

  const same = await run([
    { name: 'agent_carnet', tache: 'Tâche C' },
    { name: 'agent_carnet', tache: 'Tâche D' },
  ]);
  assert.equal(same.maxInFlight, 1, 'le même agent : l’une après l’autre');
});

test('le chat lit la réponse en flux : le texte s’affiche pendant qu’il s’écrit, et l’historique gardé repart tel quel', async () => {
  const { default: Fastify } = await import('fastify');
  const { registerChatApi } = await import('../src/api-chat.ts');
  const { getRun } = await import('../src/core/runs.ts');
  const app = Fastify();
  await registerChatApi(app);
  setSecret(API_KEY_SECRET, 'sk-ant-test-flux'); // une autre clé : un client neuf, qui prend le fetch simulé ci-dessous
  const sent: Array<Record<string, any>> = [];
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  // La seconde requête attend : le temps de regarder ce qu'affiche la page entre l'outil et la réponse.
  let answerSecond!: () => void;
  const secondHeld = new Promise<void>((resolve) => (answerSecond = resolve));
  const answer = (stop_reason: string, content: Block[]) =>
    ({ id: 'msg_flux', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content, stop_reason, stop_sequence: null, usage: { input_tokens: 5, output_tokens: 3 } });
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.pathname !== '/v1/messages') throw new Error(`Appel inattendu : ${url}`);
    sent.push(JSON.parse(String(init?.body)));
    // Un outil du carnet (son JSON arrive en morceaux), puis la réponse, coupée en deux, puis celle du message suivant.
    if (sent.length === 1) {
      return sseOf(answer('tool_use', [{ type: 'text', text: 'Je regarde le carnet.' }, { type: 'tool_use', id: 'toolu_flux', name: 'carnet_chercher', input: { texte: 'courses' } }]));
    }
    if (sent.length === 2) {
      await secondHeld;
      return sseOf(answer('end_turn', [{ type: 'text', text: 'Tu as dépensé 47 € en courses depuis lundi.' }]), held);
    }
    return sseOf(answer('end_turn', [{ type: 'text', text: 'Avec plaisir.' }]));
  }) as typeof fetch;
  const view = async (id: number) => ((await app.inject({ method: 'GET', url: `/api/conversations/${id}` })).json() as { messages: Array<{ partial: string | null; reply: string | null }> }).messages;
  try {
    const { id, runId } = (await app.inject({ method: 'POST', url: '/api/conversations', payload: { message: 'Combien en courses ?' } })).json() as { id: number; runId: number };
    // Le texte écrit avant l'outil n'est pas le début de la réponse finale : il n'est plus affiché une fois l'outil lancé.
    for (let i = 0; i < 100 && sent.length < 2; i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(sent.length, 2);
    assert.equal((await view(id))[0]!.partial, null);
    answerSecond();
    for (let i = 0; i < 100 && (await view(id))[0]!.partial === null; i++) await new Promise((r) => setTimeout(r, 10));
    // Le premier morceau est à l'écran ; la réponse finie, elle, n'existe pas encore.
    assert.deepEqual(await view(id), [{ ...(await view(id))[0]!, partial: 'Tu as dépensé 47 € en', reply: null }]);
    release();
    for (let i = 0; i < 100 && getRun(runId)!.status === 'en_cours'; i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(getRun(runId)!.status, 'termine', getRun(runId)!.error ?? '');
    const [done] = await view(id);
    assert.deepEqual([done!.partial, done!.reply], [null, 'Tu as dépensé 47 € en courses depuis lundi.']);
    assert.ok(sent.every((request) => request.stream === true));
    assert.equal((listEvents(runId).find((e) => e.type === 'reponse_claude')!.data as { request_id: string }).request_id, 'req_flux');

    // Le message suivant renvoie l'appel d'outil reconstitué du flux : son entrée complète, sans rien d'autre.
    const next = (await app.inject({ method: 'POST', url: `/api/conversations/${id}/messages`, payload: { message: 'Merci !' } })).json() as { runId: number };
    for (let i = 0; i < 100 && getRun(next.runId)!.status === 'en_cours'; i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(getRun(next.runId)!.status, 'termine', getRun(next.runId)!.error ?? '');
    assert.deepEqual(sent[2]!.messages[1].content, [
      { type: 'text', text: 'Je regarde le carnet.' },
      { type: 'tool_use', id: 'toolu_flux', name: 'carnet_chercher', input: { texte: 'courses' } },
    ]);
    assert.ok(!JSON.stringify(sent[2]).includes('__json_buf'));
  } finally {
    // Même après un échec : rien ne reste en attente (le test ne s'arrêterait pas).
    answerSecond();
    release();
    globalThis.fetch = realFetch;
  }
});

test('les actions « À valider » du message et des tâches qu’il a confiées s’affichent dans sa conversation, avec leur décision', async () => {
  const { default: Fastify } = await import('fastify');
  const { registerChatApi } = await import('../src/api-chat.ts');
  const { createApproval } = await import('../src/core/approvals.ts');
  const { rejectApproval } = await import('../src/core/runner.ts');
  const { getAgent } = await import('../src/core/registry.ts');
  const app = Fastify();
  await registerChatApi(app);
  const conversation = createConversation('hive', 'Range le carnet');
  const fake = fakeClaude([
    reply('tool_use', [{ type: 'tool_use', id: 'tu_r', name: 'agent_carnet', input: { tache: 'Range le carnet.' } }]),
    reply('end_turn', [{ type: 'text', text: 'Une note à supprimer, en attente.' }]), // l'agent carnet
    reply('end_turn', [{ type: 'text', text: 'Carnet propose de supprimer un doublon : à toi de décider.' }]),
  ]);
  const { runId, done } = startRun('hive', { trigger: 'chat', task: 'Range le carnet', conversationId: conversation.id, claudeCall: fake.call });
  await done;
  const [child] = childRuns(runId);
  const approval = createApproval({ runId: child!.id, agentId: 'carnet', tool: 'carnet_supprimer', input: { id: 1, raison: 'Doublon' }, summary: 'Supprimer la note 1 : Doublon' });
  // Une demande d'une autre exécution : pas dans cette conversation.
  createApproval({ runId: null, agentId: 'carnet', tool: 'carnet_supprimer', input: { id: 2, raison: 'x' } });

  const approvals = async () =>
    ((await app.inject({ method: 'GET', url: `/api/conversations/${conversation.id}` })).json() as { messages: Array<{ approvals: Array<Record<string, unknown>> }> }).messages[0]!
      .approvals;
  assert.deepEqual(
    (await approvals()).map((a) => [a.id, a.agentName, a.tool, a.summary, a.status]),
    [[approval.id, getAgent('carnet')!.def!.name, 'carnet_supprimer', 'Supprimer la note 1 : Doublon', 'en_attente']],
  );
  rejectApproval(approval.id);
  assert.equal((await approvals())[0]!.status, 'refusee');
});
