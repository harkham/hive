// Les agents créés depuis l'interface : des données (data/agents/<id>/) qui choisissent un harnais du dépôt.
// Créés, modifiés et supprimés par l'API, utilisables tout de suite, sans redémarrage. Faux Claude : rien de facturé.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { before, test } from 'node:test';
import Fastify from 'fastify';
import type { BetaMessage, ClaudeParams } from '../src/core/types.ts';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-agents-'));
process.env.HIVE_VAULT_KEY = crypto.randomBytes(32).toString('base64');
delete process.env.HIVE_EDITION_CODE; // comme sur le serveur : le code des harnais n'y est pas modifiable

const { config } = await import('../src/config.ts');
const { declaredTools, getAgent, getReadyAgent, listAgents, loadAgents } = await import('../src/core/registry.ts');
const { startRun } = await import('../src/core/runner.ts');
const { setAgentToolSettings, getAgentToolSettings } = await import('../src/core/toolsources.ts');
const { createNote, getNote } = await import('../src/core/notes.ts');
const { listRuns } = await import('../src/core/runs.ts');
const { registerApi } = await import('../src/api.ts');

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

const app = Fastify();
await registerApi(app);
const call = async (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown) => {
  const response = await app.inject({ method, url, payload: payload as Record<string, unknown> });
  return { status: response.statusCode, body: response.json() as Record<string, any> };
};
const toolNames = (agentId: string) => declaredTools(getReadyAgent(agentId).def).map((t) => t.name);

before(async () => {
  await loadAgents();
});

test('premier démarrage : Hive, Carnet et Courrier sont copiés dans les données, avec leur harnais et leurs outils', () => {
  assert.deepEqual(fs.readdirSync(config.agentsDir).filter((n) => !n.startsWith('.')).sort(), ['carnet', 'courrier', 'hive']);
  // Courrier arrive avec ses outils : l'envoi de mails, avec ton accord par défaut.
  assert.deepEqual(
    { ...getAgentToolSettings('courrier').find((t) => t.tool_key === 'pack:mail:mail_envoyer') },
    { tool_key: 'pack:mail:mail_envoyer', access: 'validation' },
  );
  assert.equal(getAgent('carnet')?.harness, 'modele');
  assert.equal(getAgent('hive')?.harness, 'chat');
  assert.equal(getReadyAgent('carnet').def.name, 'Carnet');
  // Hive confie des tâches à Carnet, jamais à lui-même.
  assert.ok(toolNames('hive').includes('agent_carnet'));
  assert.ok(!toolNames('hive').includes('agent_hive'));
});

test('créer un agent : utilisable tout de suite, son rôle dans le prompt, Hive peut lui confier des tâches', async () => {
  const { body: harnais } = await call('GET', '/api/harnais');
  assert.deepEqual(
    harnais.harnesses.map((h: { id: string }) => h.id),
    ['modele', 'chat', 'claude-code'],
  );
  assert.match(harnais.roleTemplate, /NOM_AGENT/);

  const created = await call('POST', '/api/agents', {
    id: 'tri-mails',
    name: 'Tri des mails',
    description: 'Trie les mails reçus.',
    harness: 'modele',
    instructions: 'Tu tries les mails. Signe « Trieur ».',
  });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  assert.equal(created.body.harnessName, 'Modèle');
  assert.ok(toolNames('hive').includes('agent_tri_mails'), 'Hive le voit sans redémarrage');

  const requests: ClaudeParams[] = [];
  const run = await startRun('tri-mails', {
    trigger: 'test',
    task: 'Trie',
    claudeCall: async (params: ClaudeParams) => {
      requests.push(structuredClone(params));
      return reply('end_turn', [{ type: 'text', text: 'Trié.' }]);
    },
  }).done;
  assert.equal(run.status, 'termine', run.error ?? '');
  assert.match(JSON.stringify(requests[0]!.system), /Signe « Trieur »/);

  // Nom et description modifiables ; le rôle aussi (c'est une donnée), pas le code du harnais (il vient du dépôt).
  const renamed = await call('PUT', '/api/agents/tri-mails', { description: 'Trie et résume les mails.' });
  assert.equal(renamed.body.description, 'Trie et résume les mails.');
  assert.equal(renamed.body.name, 'Tri des mails');
  const files = await call('GET', '/api/agents/tri-mails');
  assert.deepEqual(files.body.files, ['instructions.md', 'harnais.ts']);
  assert.equal((await call('GET', '/api/agents/tri-mails/files/instructions.md')).body.editable, true);
  assert.equal((await call('GET', '/api/agents/tri-mails/files/harnais.ts')).body.editable, false);
  assert.equal((await call('PUT', '/api/agents/tri-mails/files/instructions.md', { content: 'Nouveau rôle.' })).status, 200);
  assert.equal(fs.readFileSync(path.join(config.agentsDir, 'tri-mails', 'instructions.md'), 'utf8'), 'Nouveau rôle.');
  assert.equal((await call('PUT', '/api/agents/tri-mails/files/harnais.ts', { content: 'cassé' })).status, 403);
  assert.equal((await call('GET', '/api/agents/tri-mails/files/agent.json')).status, 404); // seulement les deux fichiers montrés
});

test('création refusée : id invalide ou trop long, doublon, harnais inconnu', async () => {
  const base = { name: 'X', description: 'X', harness: 'modele', instructions: 'X' };
  assert.equal((await call('POST', '/api/agents', { ...base, id: 'Pas Bon' })).status, 400);
  assert.equal((await call('POST', '/api/agents', { ...base, id: 'a'.repeat(41) })).status, 400);
  assert.equal((await call('POST', '/api/agents', { ...base, id: 'carnet' })).status, 400);
  assert.equal((await call('POST', '/api/agents', { ...base, id: 'autre', harness: 'inexistant' })).status, 400);
  assert.ok(!fs.existsSync(path.join(config.agentsDir, 'autre')));
});

test('supprimer : ce qui était propre à l’agent part, ses exécutions restent ; Hive ne se supprime pas', async () => {
  setAgentToolSettings('tri-mails', [{ key: 'pack:web:web_search', access: 'lecture' }]);
  const note = createNote({ scope: 'agents', agents: ['tri-mails'], title: 'Filtre', content: 'Ignore les pubs.', author: 'moi' });
  assert.equal((await call('DELETE', '/api/agents/hive')).status, 400);

  assert.equal((await call('DELETE', '/api/agents/tri-mails')).status, 200);
  assert.ok(!getAgent('tri-mails'));
  assert.ok(!fs.existsSync(path.join(config.agentsDir, 'tri-mails')));
  assert.ok(!toolNames('hive').includes('agent_tri_mails'));
  assert.deepEqual(getAgentToolSettings('tri-mails'), []);
  assert.deepEqual(getNote(note.id)?.agents, []);
  assert.equal(listRuns({ agentId: 'tri-mails' }).length, 1);

  // Un agent livré supprimé ne revient pas au démarrage suivant.
  assert.equal((await call('DELETE', '/api/agents/carnet')).status, 200);
  assert.equal((await call('DELETE', '/api/agents/courrier')).status, 200);
  await loadAgents();
  assert.deepEqual(
    listAgents().map((a) => a.id),
    ['hive'],
  );
  // Une installation d'avant Courrier (pas de liste des agents livrés) : Courrier arrive, Carnet supprimé ne revient pas.
  fs.rmSync(path.join(config.agentsDir, '.agents-livres.json'));
  await loadAgents();
  assert.deepEqual(listAgents().map((a) => a.id).sort(), ['courrier', 'hive']);
  assert.equal((await call('DELETE', '/api/agents/courrier')).status, 200);
  await loadAgents();
  assert.deepEqual(
    listAgents().map((a) => a.id),
    ['hive'],
  );
});

test('agent.json illisible ou harnais inconnu : cet agent est en erreur, les autres tournent', async () => {
  fs.mkdirSync(path.join(config.agentsDir, 'casse'));
  fs.writeFileSync(path.join(config.agentsDir, 'casse', 'agent.json'), '{ pas du json');
  fs.mkdirSync(path.join(config.agentsDir, 'orphelin'));
  fs.writeFileSync(path.join(config.agentsDir, 'orphelin', 'agent.json'), JSON.stringify({ name: 'O', description: 'O', harness: 'disparu' }));
  await loadAgents();
  assert.ok(getAgent('casse')?.error);
  assert.match(getAgent('orphelin')?.error ?? '', /Harnais inconnu : disparu/);
  assert.ok(getAgent('hive')?.def);
});
