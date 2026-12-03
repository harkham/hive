// Tes retours sur une exécution : ajoutés à la note « Retours pour <agent> » du carnet, épinglée et lue par cet agent
// seul, qu'il relit donc à chaque exécution. Faux Claude : rien de facturé.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { before, test } from 'node:test';
import Fastify from 'fastify';
import { ZodError } from 'zod';
import type { BetaMessage, ClaudeParams } from '../src/core/types.ts';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-retours-'));
process.env.HIVE_VAULT_KEY = crypto.randomBytes(32).toString('base64');

const { loadAgents } = await import('../src/core/registry.ts');
const { startRun } = await import('../src/core/runner.ts');
const { deleteNote, getNote, updateNote } = await import('../src/core/notes.ts');
const { registerApi } = await import('../src/api.ts');

const app = Fastify();
// Comme src/app.ts : une validation refusée répond 400.
app.setErrorHandler((error: Error & { statusCode?: number }, _req, reply) =>
  reply.status(error instanceof ZodError ? 400 : (error.statusCode ?? 500)).send({ error: error.message }),
);
await registerApi(app);
const call = async (url: string, payload: unknown) => {
  const response = await app.inject({ method: 'POST', url, payload: payload as Record<string, unknown> });
  return { status: response.statusCode, body: response.json() as Record<string, any> };
};

/** Lance l'agent avec un faux Claude qui répond tout de suite ; rend le numéro de l'exécution et le prompt système reçu. */
async function lancer(agentId: string): Promise<{ runId: number; system: string }> {
  const requests: ClaudeParams[] = [];
  const { runId, done } = startRun(agentId, {
    trigger: 'test',
    task: 'Fais ton travail habituel.',
    claudeCall: async (params: ClaudeParams) => {
      requests.push(structuredClone(params));
      return {
        id: 'msg',
        type: 'message',
        role: 'assistant',
        model: 'claude-opus-5-5',
        content: [{ type: 'text', text: 'Fait.' }],
        stop_reason: 'end_turn',
        stop_details: null,
        usage: { input_tokens: 10, output_tokens: 5 },
      } as unknown as BetaMessage;
    },
  });
  const run = await done;
  assert.equal(run.status, 'termine', run.error ?? '');
  return { runId, system: JSON.stringify(requests[0]!.system) };
}

before(async () => {
  await loadAgents();
});

test('un retour crée la note « Retours pour Carnet », épinglée et lue par Carnet seul, qui la relit à l’exécution suivante', async () => {
  const { runId } = await lancer('carnet');
  const { status, body: note } = await call(`/api/runs/${runId}/retour`, { avis: 'a_corriger', texte: '  Réponds en trois lignes au plus.  ' });
  assert.equal(status, 200, JSON.stringify(note));
  assert.equal(note.title, 'Retours pour Carnet');
  assert.equal(note.pinned, true);
  assert.equal(note.scope, 'agents');
  assert.deepEqual(note.agents, ['carnet']);
  assert.equal(note.author, 'moi');
  assert.match(note.content, new RegExp(`exécution ${runId} · À corriger : Réponds en trois lignes au plus\\.$`));

  // Le harnais modèle le relit…
  assert.match((await lancer('carnet')).system, /Réponds en trois lignes au plus\./);
  // … mais Hive (harnais du chat) ne le voit pas : il ne lui est pas destiné.
  const hive = await lancer('hive');
  assert.doesNotMatch(hive.system, /trois lignes/);

  // Le harnais du chat relit les siens.
  assert.equal((await call(`/api/runs/${hive.runId}/retour`, { avis: 'bien', texte: 'Parfait, garde ce ton.' })).status, 200);
  assert.match((await lancer('hive')).system, /exécution \d+ · Bien : Parfait, garde ce ton\./);
  assert.doesNotMatch((await lancer('carnet')).system, /garde ce ton/);
});

test('les retours suivants s’ajoutent à la même note, même renommée ; supprimée, le suivant en recrée une', async () => {
  const { runId } = await lancer('courrier');
  const premier = (await call(`/api/runs/${runId}/retour`, { avis: 'a_corriger', texte: 'Signe « Fabien ».' })).body;
  const second = (await call(`/api/runs/${runId}/retour`, { avis: 'bien', texte: 'Ton\ntrès\n\njuste.' })).body;
  assert.equal(second.id, premier.id);
  // Une ligne par retour, la plus récente en dernier ; un texte sur plusieurs lignes tient sur la sienne.
  assert.match(second.content, /· À corriger : Signe « Fabien »\.\n- .*· Bien : Ton très juste\.$/);

  // Renommée et réécrite par toi dans le carnet : le retour suivant y arrive quand même, sans toucher à ce que tu as écrit.
  updateNote(premier.id, { title: 'Ce que Courrier doit savoir', content: 'Signe toujours « Fabien ».' });
  const troisieme = (await call(`/api/runs/${runId}/retour`, { avis: 'a_corriger', texte: 'Pas de formule trop longue.' })).body;
  assert.equal(troisieme.id, premier.id);
  assert.equal(troisieme.title, 'Ce que Courrier doit savoir');
  assert.match(troisieme.content, /^Signe toujours « Fabien »\.\n- .*· À corriger : Pas de formule trop longue\.$/);

  deleteNote(premier.id);
  const nouvelle = (await call(`/api/runs/${runId}/retour`, { avis: 'bien', texte: 'Bien.' })).body;
  assert.notEqual(nouvelle.id, premier.id);
  assert.equal(nouvelle.title, 'Retours pour Courrier');
  assert.equal(getNote(premier.id), undefined);
});

test('retour refusé : texte vide ou trop long, avis inconnu, exécution inconnue', async () => {
  const { runId } = await lancer('carnet');
  assert.equal((await call(`/api/runs/${runId}/retour`, { avis: 'bien', texte: '   ' })).status, 400);
  assert.equal((await call(`/api/runs/${runId}/retour`, { avis: 'bien', texte: 'x'.repeat(1001) })).status, 400);
  assert.equal((await call(`/api/runs/${runId}/retour`, { avis: 'super', texte: 'Bien.' })).status, 400);
  assert.equal((await call('/api/runs/99999/retour', { avis: 'bien', texte: 'Bien.' })).status, 404);
});
