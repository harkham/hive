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
const { driveChercher, driveLire, driveLister, driveCreerDocument, driveTableurAjouter, setGoogleFolder, clearGoogleFolder, googleStatus } = await import(
  '../src/tools/google-drive.ts'
);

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
  // Activer un outil, c'est l'autoriser : en lecture s'il se dit en lecture seule, en écriture sinon. Jamais « avec ton accord » d'office.
  assert.equal(source.tools.find((t) => t.name === 'echo__repeter')?.defaultAccess, 'lecture');
  assert.equal(source.tools.find((t) => t.name === 'echo__echouer')?.defaultAccess, 'ecriture');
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
  // Les 5 outils du harnais + les 2 outils MCP activés + tache_non_faite.
  assert.equal(fake.requests[0]!.tools?.length, 8);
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
    { key: 'harnais:carnet_supprimer', access: 'lecture' }, // Écriture dans le code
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

test('Google Drive : un fichier Word est lu en texte ; Excel et PowerPoint ne sont pas lus comme du texte ; XML et JSON le sont', async () => {
  setSecret('google.client_id', 'id-client');
  setSecret('google.client_secret', 'secret-client');
  setSecret('google.refresh_token', 'refresh');
  const types: Record<string, string> = {
    word: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    excel: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    powerpoint: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    xml: 'application/xml',
    json: 'application/json',
    flux: 'application/atom+xml',
  };
  // Un vrai .docx minimal : une archive zip (fichier stocké) avec word/document.xml.
  const xml = Buffer.from(
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Développeuse web</w:t></w:r></w:p></w:body></w:document>',
  );
  const nom = Buffer.from('word/document.xml');
  const entete = Buffer.alloc(26);
  entete.writeUInt32LE(xml.length, 14);
  entete.writeUInt32LE(xml.length, 18);
  entete.writeUInt16LE(nom.length, 22);
  const local = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), entete, nom, xml]);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  entete.copy(central, 6);
  const fin = Buffer.alloc(22);
  fin.writeUInt32LE(0x06054b50, 0);
  fin.writeUInt16LE(1, 10);
  fin.writeUInt32LE(local.length, 16);
  const docx = Buffer.concat([local, central, nom, fin]);
  const downloads: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL) => {
    const url = String(input);
    const json = (data: unknown) => new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } });
    if (url.startsWith('https://oauth2.googleapis.com/token')) return json({ access_token: 'acces', expires_in: 3600 });
    const id = /\/files\/([a-z]+)\?/.exec(url)?.[1];
    if (id && url.includes('alt=media')) {
      downloads.push(id);
      return new Response(id === 'word' ? docx : id === 'excel' || id === 'powerpoint' ? 'PK\u0003\u0004 archive zip' : `contenu ${id}`);
    }
    if (id && types[id]) return json({ id, name: id, mimeType: types[id], size: '100' });
    return new Response('{}', { status: 404 });
  }) as typeof fetch;
  try {
    const ctx = {} as ToolContext;
    assert.equal(((await driveLire.run({ id: 'word' }, ctx)) as { contenu: string }).contenu, 'Développeuse web');
    for (const id of ['excel', 'powerpoint']) {
      const lu = (await driveLire.run({ id }, ctx)) as { contenu: string | null; remarque?: string };
      assert.equal(lu.contenu, null, id);
      assert.match(lu.remarque ?? '', /non lisible/);
    }
    for (const id of ['xml', 'json', 'flux']) assert.equal(((await driveLire.run({ id }, ctx)) as { contenu: string }).contenu, `contenu ${id}`);
    assert.deepEqual(downloads, ['word', 'xml', 'json', 'flux']);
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

test('Google Drive limité à un dossier : sous-dossiers compris, le reste refusé avant toute lecture', async () => {
  setSecret('google.client_id', 'id-client');
  setSecret('google.client_secret', 'secret-client');
  setSecret('google.refresh_token', 'refresh');
  // Le Drive simulé : racine-drive ─┬─ dossier-hive ─┬─ doc-hive
  //                                 │                └─ sous-dossier ── tres-profond ── doc-profond
  //                                 └─ dossier-autre ── doc-secret
  // et doc-partage, partagé depuis un dossier qu'on ne peut pas lire (parent-inconnu).
  const FOLDER = 'application/vnd.google-apps.folder';
  const files: Record<string, { name: string; mimeType: string; parents: string[] }> = {
    'racine-drive': { name: 'Mon Drive', mimeType: FOLDER, parents: [] },
    'dossier-hive': { name: 'Hive', mimeType: FOLDER, parents: ['racine-drive'] },
    'doc-hive': { name: 'CV', mimeType: 'application/vnd.google-apps.document', parents: ['dossier-hive'] },
    'sous-dossier': { name: 'Sous', mimeType: FOLDER, parents: ['dossier-hive'] },
    'tres-profond': { name: 'Profond', mimeType: FOLDER, parents: ['sous-dossier'] },
    'doc-profond': { name: 'Lettre', mimeType: 'application/vnd.google-apps.document', parents: ['tres-profond'] },
    'dossier-autre': { name: 'Autre', mimeType: FOLDER, parents: ['racine-drive'] },
    'doc-secret': { name: 'Banque', mimeType: 'application/vnd.google-apps.document', parents: ['dossier-autre'] },
    'doc-partage': { name: 'Partagé', mimeType: 'application/vnd.google-apps.document', parents: ['parent-inconnu'] },
  };
  const idOf = (id: string) => (id === 'root' ? 'racine-drive' : id);
  const calls: string[] = [];
  let uploaded = '';
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push(decodeURIComponent(url.href.replaceAll('+', ' ')));
    const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
    if (url.hostname === 'oauth2.googleapis.com') return json({ access_token: 'acces', expires_in: 3600 });
    if (url.pathname === '/upload/drive/v3/files') {
      uploaded = String(init?.body);
      return json({ id: 'nouveau', name: 'Note', mimeType: 'application/vnd.google-apps.document' });
    }
    const [, , , , id, extra] = url.pathname.split('/'); // /drive/v3/files/<id>/<extra>
    if (id) {
      const file = files[idOf(id)];
      if (!file) return json({ error: { message: `File not found: ${id}` } }, 404);
      if (extra === 'export') return new Response(`Contenu de ${id}`);
      if (url.searchParams.get('fields') === 'parents') return json({ parents: file.parents });
      return json({ id: idOf(id), name: file.name, mimeType: file.mimeType });
    }
    // Recherche : les fichiers dont un parent est cité dans la requête (« 'x' in parents »), comme l'API.
    const q = url.searchParams.get('q')!;
    const parents = [...q.matchAll(/'([\w-]+)' in parents/g)].map((m) => idOf(m[1]!));
    const found = Object.entries(files)
      .filter(([, f]) => (parents.length === 0 || f.parents.some((p) => parents.includes(p))))
      .filter(([, f]) => (q.includes(`mimeType = '${FOLDER}'`) ? f.mimeType === FOLDER : !q.includes('fullText') || f.mimeType !== FOLDER))
      .map(([fileId, f]) => ({ id: fileId, name: f.name, mimeType: f.mimeType }));
    return json({ files: found });
  }) as typeof fetch;
  const ctx = {} as ToolContext;
  const names = (result: unknown) => (result as Array<{ nom: string }>).map((f) => f.nom).sort();
  try {
    // Réglage : un lien Drive (avec ?usp=sharing) ou un id nu ; pas un fichier, pas n'importe quoi.
    await assert.rejects(setGoogleFolder('pas un lien'), /Colle le lien/);
    await assert.rejects(setGoogleFolder('doc-secret'), /n’est pas un dossier/);
    await setGoogleFolder('dossier-hive');
    await setGoogleFolder('https://drive.google.com/drive/folders/dossier-hive?usp=sharing');
    assert.deepEqual(googleStatus().folder, { id: 'dossier-hive', name: 'Hive' });
    assert.match(listSources().find((s) => s.id === 'google-drive')!.message!, /limité au dossier « Hive »/);

    // Lister : sans dossier, on part du dossier autorisé ; un dossier profond passe ; dehors, refusé.
    assert.deepEqual(names(await driveLister.run({}, ctx)), ['CV', 'Sous']);
    assert.deepEqual(names(await driveLister.run({ dossier_id: 'tres-profond' }, ctx)), ['Lettre']);
    await assert.rejects(async () => driveLister.run({ dossier_id: 'dossier-autre' }, ctx), /Hors du dossier autorisé.*« Hive »/);
    await assert.rejects(async () => driveLister.run({ dossier_id: 'root' }, ctx), /Hors du dossier autorisé/);

    // Lire : un fichier profond passe ; dehors, ou sous un parent illisible, refusé sans rien lire de son contenu.
    calls.length = 0;
    assert.equal(((await driveLire.run({ id: 'doc-profond' }, ctx)) as { contenu: string }).contenu, 'Contenu de doc-profond');
    await assert.rejects(async () => driveLire.run({ id: 'doc-secret' }, ctx), /Hors du dossier autorisé/);
    await assert.rejects(async () => driveLire.run({ id: 'doc-partage' }, ctx), /Hors du dossier autorisé/);
    assert.ok(!calls.some((c) => /doc-(secret|partage)(\/export|\?(?!fields=parents))/.test(c)), 'aucune lecture de contenu hors du dossier');

    // Chercher : dans le dossier et ses sous-dossiers seulement, chaque requête limitée par « in parents ».
    calls.length = 0;
    assert.deepEqual(names(await driveChercher.run({ texte: 'cv' }, ctx)), ['CV', 'Lettre']);
    const searches = calls.filter((c) => c.includes('fullText'));
    assert.ok(searches.length > 0 && searches.every((c) => c.includes('in parents')));

    // Créer : dans le dossier autorisé par défaut ; ailleurs, refusé.
    await driveCreerDocument.run({ titre: 'Note', contenu: 'Texte' }, ctx);
    assert.match(uploaded, /"parents":\["dossier-hive"\]/);
    await assert.rejects(async () => driveCreerDocument.run({ titre: 'Note', contenu: 'Texte', dossier_id: 'dossier-autre' }, ctx), /Hors du dossier/);

    // Sans limite : tout le Drive, comme avant.
    clearGoogleFolder();
    assert.equal(googleStatus().folder, null);
    assert.deepEqual(names(await driveLister.run({}, ctx)), ['Autre', 'Hive']);
    assert.equal(((await driveLire.run({ id: 'doc-secret' }, ctx)) as { contenu: string }).contenu, 'Contenu de doc-secret');
  } finally {
    globalThis.fetch = realFetch;
    clearGoogleFolder();
  }
});

test('Google Sheets : tableur créé au premier appel avec ses colonnes, lignes ajoutées ensuite, valeurs jamais lues comme formules', async () => {
  setSecret('google.client_id', 'id-client');
  setSecret('google.client_secret', 'secret-client');
  setSecret('google.refresh_token', 'refresh');
  let sheet: { id: string; name: string; parents: string[] } | null = null;
  const appended: Array<{ params: URLSearchParams; values: unknown[][] }> = [];
  let formatted = 0;
  let disabled = false;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
    if (url.hostname === 'oauth2.googleapis.com') return json({ access_token: 'acces', expires_in: 3600 });
    if (url.hostname === 'sheets.googleapis.com') {
      if (disabled) return json({ error: { message: 'Google Sheets API has not been used in project 1 before or it is disabled.' } }, 403);
      if (url.pathname.endsWith(':append')) {
        appended.push({ params: url.searchParams, values: (JSON.parse(String(init?.body)) as { values: unknown[][] }).values });
        return json({ updates: {} });
      }
      if (url.pathname.endsWith(':batchUpdate')) formatted++;
      return json({});
    }
    if (url.pathname === '/drive/v3/files' && init?.method === 'POST') {
      const meta = JSON.parse(String(init.body)) as { name: string; mimeType: string; parents: string[] };
      assert.equal(meta.mimeType, 'application/vnd.google-apps.spreadsheet');
      sheet = { id: 'tableur-1', name: meta.name, parents: meta.parents };
      return json({ id: sheet.id, name: sheet.name, mimeType: meta.mimeType, webViewLink: 'https://docs.google.com/spreadsheets/d/tableur-1' });
    }
    if (url.pathname === '/drive/v3/files') {
      const q = url.searchParams.get('q')!;
      const found = sheet && q.includes(`name = '${sheet.name}'`) && q.includes(`'${sheet.parents[0]}' in parents`);
      return json({ files: found ? [{ id: sheet!.id, name: sheet!.name, webViewLink: 'https://docs.google.com/spreadsheets/d/tableur-1' }] : [] });
    }
    return json({ error: { message: 'inattendu' } }, 404);
  }) as typeof fetch;
  const ctx = {} as ToolContext;
  const colonnes = ['Date', 'Intitulé', 'Lien', 'Statut'];
  try {
    const first = (await driveTableurAjouter.run(
      { titre: 'Offres d’emploi', colonnes, lignes: [['2026-12-01', 'Développeur web', 'https://exemple.fr/1', '']] },
      ctx,
    )) as { cree: boolean; ajoutees: number; lien: string };
    assert.deepEqual({ cree: first.cree, ajoutees: first.ajoutees }, { cree: true, ajoutees: 1 });
    assert.deepEqual(sheet!.parents, ['root']);
    assert.deepEqual(appended[0]!.values, [colonnes, ['2026-12-01', 'Développeur web', 'https://exemple.fr/1', '']]);
    assert.equal(appended[0]!.params.get('valueInputOption'), 'RAW');
    assert.equal(formatted, 1, 'colonnes en gras et figées à la création');

    // Le même tableur, retrouvé par son titre : seulement les nouvelles lignes ; une « formule » venue du web reste du texte.
    const second = (await driveTableurAjouter.run({ titre: 'Offres d’emploi', colonnes, lignes: [['2026-12-08', '=IMPORTXML("https://pirate.example")', null]] }, ctx)) as { cree: boolean };
    assert.equal(second.cree, false);
    assert.deepEqual(appended[1]!.values, [['2026-12-08', '=IMPORTXML("https://pirate.example")', '']]);
    assert.equal(appended[1]!.params.get('valueInputOption'), 'RAW');
    assert.equal(formatted, 1);

    await assert.rejects(async () => driveTableurAjouter.run({ titre: 'Offres d’emploi', colonnes, lignes: [['a', 'b', 'c', 'd', 'e']] }, ctx), /5 valeurs pour 4 colonnes/);
    disabled = true;
    await assert.rejects(async () => driveTableurAjouter.run({ titre: 'Offres d’emploi', colonnes, lignes: [['x']] }, ctx), /L’API Google Sheets n’est pas activée/);
  } finally {
    globalThis.fetch = realFetch;
  }
});
