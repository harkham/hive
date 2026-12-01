// Coffre, serveurs MCP et Google Drive, sans réseau ni API facturée :
// un vrai serveur MCP de test est lancé en local (test/fixtures/mcp-echo.ts), et Google est simulé.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { BetaMessage, ClaudeParams, ToolContext } from '../src/core/types.ts';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-outils-'));
process.env.HIVE_VAULT_KEY = crypto.randomBytes(32).toString('base64');

const { setSecret, getSecret, listSecrets, resolveTemplate } = await import('../src/core/vault.ts');
const { saveMcpServer, closeAllClients, deleteMcpServer } = await import('../src/core/mcp.ts');
const { listSources, setAgentToolSettings } = await import('../src/core/toolsources.ts');
const { loadAgents } = await import('../src/core/registry.ts');
const { startRun, acceptApproval, rejectApproval } = await import('../src/core/runner.ts');
const { listApprovals } = await import('../src/core/approvals.ts');
const { getNote, listNotes } = await import('../src/core/notes.ts');
const { listEvents } = await import('../src/core/journal.ts');
const { driveChercher, driveLire } = await import('../src/tools/google-drive.ts');

const fixture = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'mcp-echo.ts');

function reply(stop_reason: BetaMessage['stop_reason'], content: Array<Record<string, unknown>>): BetaMessage {
  return {
    id: 'msg',
    type: 'message',
    role: 'assistant',
    model: 'claude-opus-5-5',
    content,
    stop_reason,
    stop_details: null,
    usage: { input_tokens: 10, output_tokens: 5 },
  } as unknown as BetaMessage;
}
function fakeClaude(script: BetaMessage[]) {
  const requests: ClaudeParams[] = [];
  return {
    requests,
    call: async (params: ClaudeParams) => {
      requests.push(structuredClone(params));
      return script.shift()!;
    },
  };
}
const resultsOf = (params: ClaudeParams) => params.messages.at(-1)!.content as Array<{ content: string; is_error?: boolean }>;

before(async () => {
  await loadAgents();
});
after(async () => {
  await closeAllClients();
});

test('coffre : chiffré, jamais listé en clair, utilisable dans les modèles', () => {
  setSecret('essai.jeton', 'très-secret');
  assert.equal(getSecret('essai.jeton'), 'très-secret');
  assert.deepEqual(
    listSecrets().map((s) => Object.keys(s).sort()),
    [['name', 'updated_at']],
  );
  const raw = JSON.stringify(fs.readFileSync(path.join(process.env.DATA_DIR!, 'hive.db')).toString('latin1'));
  assert.ok(!raw.includes('très-secret'), 'la valeur ne doit pas apparaître en clair dans la base');
  assert.equal(resolveTemplate('Bearer {{secret:essai.jeton}}'), 'Bearer très-secret');
  assert.equal(resolveTemplate('{{data}}/x'), `${process.env.DATA_DIR}/x`);
  assert.throws(() => resolveTemplate('{{secret:absent}}'), /Secret manquant/);
});

test('serveur MCP stdio : installation, outils listés, appels depuis un agent', async () => {
  const server = await saveMcpServer({
    id: 'echo',
    name: 'Écho',
    transport: 'stdio',
    command: process.execPath,
    args: ['--disable-warning=ExperimentalWarning', fixture],
  });
  assert.equal(server.last_error, null);
  assert.deepEqual(server.tools.map((t) => t.name).sort(), ['echouer', 'repeter']);

  const source = listSources().find((s) => s.id === 'echo')!;
  assert.equal(source.kind, 'mcp');
  assert.ok(source.tools.every((t) => t.defaultAccess === 'validation'), 'un outil MCP démarre « avec ton accord »');
  assert.equal(source.tools.find((t) => t.name === 'echo__repeter')?.readOnlyHint, true);

  setAgentToolSettings('carnet', [
    { key: 'mcp:echo:repeter', access: 'lecture' },
    { key: 'mcp:echo:echouer', access: 'lecture' },
  ]);
  const fake = fakeClaude([
    reply('tool_use', [
      { type: 'tool_use', id: 't1', name: 'echo__repeter', input: { texte: 'salut' } },
      { type: 'tool_use', id: 't2', name: 'echo__echouer', input: {} },
    ]),
    reply('end_turn', [{ type: 'text', text: 'Fini.' }]),
  ]);
  const run = await startRun('carnet', { trigger: 'test', task: 'Teste', claudeCall: fake.call }).done;
  assert.equal(run.status, 'termine', run.error ?? '');
  // Les 5 outils du harnais + les 2 outils MCP activés.
  assert.equal(fake.requests[0]!.tools?.length, 7);
  const results = resultsOf(fake.requests[1]!);
  assert.equal(results[0]!.content, 'écho : salut');
  assert.equal(results[1]!.is_error, true);
  assert.match(results[1]!.content, /raté exprès/);
});

test('outil MCP « avec ton accord » : mis en attente, exécuté une fois accepté', async () => {
  setAgentToolSettings('carnet', [{ key: 'mcp:echo:repeter', access: 'validation' }]);
  const fake = fakeClaude([
    reply('tool_use', [{ type: 'tool_use', id: 't1', name: 'echo__repeter', input: { texte: 'plus tard' } }]),
    reply('end_turn', [{ type: 'text', text: 'Demandé.' }]),
  ]);
  await startRun('carnet', { trigger: 'test', task: 'Teste', claudeCall: fake.call }).done;
  assert.match(resultsOf(fake.requests[1]!)[0]!.content, /Demande n°\d+ enregistrée/);
  const [approval] = listApprovals('en_attente');
  assert.equal(approval?.tool, 'echo__repeter');
  // Pendant que l'action tourne, une autre décision (double clic, second appareil) est refusée : elle ne s'exécute qu'une fois.
  const accepting = acceptApproval(approval!.id);
  assert.throws(() => rejectApproval(approval!.id), /déjà traitée/);
  await assert.rejects(acceptApproval(approval!.id), /déjà traitée/);
  await accepting;
  assert.equal(listApprovals('acceptee')[0]?.result, 'écho : plus tard');

  await deleteMcpServer('echo');
  assert.ok(!listSources().some((s) => s.id === 'echo'));
});

test('niveau d’accès d’un outil du harnais choisi dans l’interface, dans les deux sens', async () => {
  setAgentToolSettings('carnet', [
    { key: 'harnais:carnet_ecrire', access: 'validation' }, // Écriture dans le code
    { key: 'harnais:carnet_supprimer', access: 'lecture' }, // Avec ton accord dans le code
  ]);
  const fake = fakeClaude([
    reply('tool_use', [{ type: 'tool_use', id: 't1', name: 'carnet_ecrire', input: { titre: 'Banque', contenu: 'Crédit mutuel', portee: 'agent' } }]),
    reply('end_turn', [{ type: 'text', text: 'Demandé.' }]),
  ]);
  await startRun('carnet', { trigger: 'test', task: 'Note ma banque', claudeCall: fake.call }).done;
  // Claude sait que l'outil attend ta validation, et rien n'est écrit avant que tu acceptes.
  const ecrire = fake.requests[0]!.tools!.find((t) => 'name' in t && t.name === 'carnet_ecrire') as { description: string };
  assert.match(ecrire.description, /validation de l'utilisateur/);
  assert.match(resultsOf(fake.requests[1]!)[0]!.content, /Demande n°\d+ enregistrée/);
  assert.ok(!listNotes().some((n) => n.title === 'Banque'));
  const [approval] = listApprovals('en_attente');
  await acceptApproval(approval!.id);
  const note = listNotes().find((n) => n.title === 'Banque');
  assert.ok(note);

  // carnet_supprimer, passé en lecture, s'exécute tout de suite.
  const fake2 = fakeClaude([
    reply('tool_use', [{ type: 'tool_use', id: 't2', name: 'carnet_supprimer', input: { id: note.id, raison: 'essai' } }]),
    reply('end_turn', [{ type: 'text', text: 'Supprimée.' }]),
  ]);
  await startRun('carnet', { trigger: 'test', task: 'Supprime-la', claudeCall: fake2.call }).done;
  assert.equal(resultsOf(fake2.requests[1]!)[0]!.content, `Note n°${note.id} supprimée.`);
  assert.equal(getNote(note.id), undefined);

  // Les limites : un outil exécuté par l'API n'a pas de niveau ; une délégation ne peut pas attendre ta validation.
  assert.throws(() => setAgentToolSettings('hive', [{ key: 'harnais:web_search', access: 'ecriture' }]), /API Claude/);
  assert.throws(() => setAgentToolSettings('hive', [{ key: 'harnais:agent_carnet', access: 'validation' }]), /attendre ta validation/);
  setAgentToolSettings('carnet', []);
});

test('Google Drive : recherche et lecture d’un Google Doc (API Google simulée)', async () => {
  setSecret('google.client_id', 'id-client');
  setSecret('google.client_secret', 'secret-client');
  setSecret('google.refresh_token', 'refresh');
  const calls: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL) => {
    const url = String(input);
    calls.push(url);
    const json = (data: unknown) => new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } });
    if (url.startsWith('https://oauth2.googleapis.com/token')) return json({ access_token: 'acces', expires_in: 3600 });
    if (url.includes('/files?')) {
      return json({ files: [{ id: 'f1', name: 'Budget 2026', mimeType: 'application/vnd.google-apps.document', webViewLink: 'https://docs/f1' }] });
    }
    if (url.includes('/files/f1/export')) return new Response('Contenu du doc');
    if (url.includes('/files/f1?')) return json({ id: 'f1', name: 'Budget 2026', mimeType: 'application/vnd.google-apps.document' });
    return new Response('{}', { status: 404 });
  }) as typeof fetch;
  try {
    const ctx = {} as ToolContext;
    const found = (await driveChercher.run({ texte: "budget l'an" }, ctx)) as Array<Record<string, unknown>>;
    assert.equal(found[0]!.nom, 'Budget 2026');
    const searchUrl = decodeURIComponent(calls.find((c) => c.includes('/files?'))!.replaceAll('+', ' '));
    assert.match(searchUrl, /name contains 'budget l\\'an'/);
    const doc = (await driveLire.run({ id: 'f1' }, ctx)) as Record<string, unknown>;
    assert.equal(doc.contenu, 'Contenu du doc');
    assert.ok(calls.some((c) => c.includes('/files/f1/export') && c.includes('mimeType=text%2Fplain')));
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('Google Drive : un PDF arrive à Claude en document, et le journal n’en garde que la taille', async () => {
  setSecret('google.client_id', 'id-client');
  setSecret('google.client_secret', 'secret-client');
  setSecret('google.refresh_token', 'refresh');
  const pdf = Buffer.from('%PDF-1.4 contenu de test du CV');
  const base64 = pdf.toString('base64');
  const calls: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL) => {
    const url = String(input);
    calls.push(url);
    const json = (data: unknown) => new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } });
    if (url.startsWith('https://oauth2.googleapis.com/token')) return json({ access_token: 'acces', expires_in: 3600 });
    if (url.includes('/files/cv?alt=media')) return new Response(pdf);
    if (url.includes('/files/cv?')) return json({ id: 'cv', name: 'CV', mimeType: 'application/pdf', size: String(pdf.length) });
    if (url.includes('/files/gros?')) return json({ id: 'gros', name: 'Gros', mimeType: 'application/pdf', size: '6000000' });
    return new Response('{}', { status: 404 });
  }) as typeof fetch;
  try {
    setAgentToolSettings('carnet', [{ key: 'pack:google-drive:drive_lire', access: 'lecture' }]);
    const fake = fakeClaude([
      reply('tool_use', [
        { type: 'tool_use', id: 't1', name: 'drive_lire', input: { id: 'cv' } },
        { type: 'tool_use', id: 't2', name: 'drive_lire', input: { id: 'gros' } },
      ]),
      reply('end_turn', [{ type: 'text', text: 'Lu.' }]),
    ]);
    const run = await startRun('carnet', { trigger: 'test', task: 'Lis mon CV', claudeCall: fake.call }).done;
    assert.equal(run.status, 'termine', run.error ?? '');

    // Claude reçoit le PDF tel quel, à côté de la description du fichier.
    const [cv, gros] = fake.requests[1]!.messages.at(-1)!.content as Array<{ content: unknown; is_error?: boolean }>;
    const blocks = cv!.content as Array<Record<string, unknown>>;
    assert.equal(blocks[0]!.type, 'text');
    assert.deepEqual(blocks[1], { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: base64 }, title: 'CV' });
    // Trop gros : pas téléchargé, Claude reçoit une remarque.
    assert.match(String(gros!.content), /trop gros pour être lu/);
    assert.equal(gros!.is_error, undefined);
    assert.ok(!calls.some((c) => c.includes('/files/gros?alt=media')));

    // Le journal (requêtes et résultats d'outils) ne recopie pas le PDF.
    const journal = JSON.stringify(listEvents(run.id));
    assert.ok(!journal.includes(base64), 'le PDF ne doit pas être recopié dans le journal');
    assert.match(journal, /caractères en base64, non gardés dans le journal/);
    assert.match(journal, new RegExp(`PDF de ${pdf.length} octets transmis à Claude`));
  } finally {
    globalThis.fetch = realFetch;
    setAgentToolSettings('carnet', []);
  }
});
