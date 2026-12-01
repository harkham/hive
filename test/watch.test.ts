// Lancer un agent seulement s'il y a du nouveau, avec un faux Claude : aucun appel à l'API.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { before, test } from 'node:test';
import type { BetaMessage, ClaudeParams } from '../src/core/types.ts';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-watch-'));

const { loadAgents, createAgent, getReadyAgent } = await import('../src/core/registry.ts');
const { getSettings, saveSettings } = await import('../src/core/settings.ts');
const { createNote } = await import('../src/core/notes.ts');
const { getRun } = await import('../src/core/runs.ts');
const { listEvents } = await import('../src/core/journal.ts');
const { startRun } = await import('../src/core/runner.ts');
const { setAgentToolSettings } = await import('../src/core/toolsources.ts');
const { checkWatch, getWatchState, validateWatch, watchableTools } = await import('../src/core/watch.ts');

const done = (text: string) =>
  ({
    id: 'm',
    type: 'message',
    role: 'assistant',
    model: 'claude-opus-5-5',
    content: [{ type: 'text', text }],
    stop_reason: 'end_turn',
    stop_details: null,
    usage: { input_tokens: 10, output_tokens: 5 },
  }) as unknown as BetaMessage;
const requests: ClaudeParams[] = [];
const claude = async (params: ClaudeParams) => {
  requests.push(structuredClone(params));
  return done('Vu.');
};
const watch = { tool: 'carnet_chercher', input: { texte: 'course' } };

before(async () => {
  await loadAgents();
  await createAgent({ id: 'coach', name: 'Coach', description: 'Analyse la dernière course.', harness: 'modele', instructions: 'Analyse.' });
  saveSettings(getReadyAgent('coach'), { enabled: true, schedule: '*/15 * * * *', task: 'Analyse ma dernière course.', watch });
});

test('seuls les outils en lecture, exécutés par Hive, peuvent être surveillés ; les paramètres sont vérifiés', () => {
  const agent = getReadyAgent('coach');
  const names = watchableTools(agent).map((t) => t.name);
  assert.ok(names.includes('carnet_chercher') && names.includes('carnet_lire'));
  assert.ok(!names.includes('carnet_ecrire'), 'un outil d’écriture n’est pas appelé tout seul');
  assert.throws(() => validateWatch(agent, { tool: 'carnet_ecrire', input: {} }), /pas un outil en lecture activé/);
  assert.throws(() => validateWatch(agent, { tool: 'carnet_chercher', input: {} }), /Paramètres refusés par carnet_chercher : texte/);
  validateWatch(agent, watch);
});

test('référence, puis rien tant que le résultat ne change pas, puis l’agent est lancé avec le nouveau résultat', async () => {
  let state = await checkWatch('coach', { claudeCall: claude });
  assert.equal(state.outcome, 'reference');
  assert.equal(state.runId, undefined);
  state = await checkWatch('coach', { claudeCall: claude });
  assert.equal(state.outcome, 'rien');

  createNote({ scope: 'global', title: 'Course du dimanche', content: '12 km en 1 h 05', author: 'moi' });
  state = await checkWatch('coach', { claudeCall: claude });
  assert.equal(state.outcome, 'lance');
  const run = getRun(state.runId!)!;
  assert.equal(run.trigger, 'nouveaute');
  // La tâche affichée reste la tâche habituelle ; le résultat de l'outil va au harnais, et dans le journal.
  assert.equal(run.task, 'Analyse ma dernière course.');
  await new Promise((resolve) => setTimeout(resolve, 50));
  const sent = JSON.stringify(requests.at(-1)!.messages[0]!.content);
  assert.match(sent, /^"Analyse ma dernière course\.\\n\\nLancé parce que le résultat de carnet_chercher a changé/);
  assert.match(sent, /Course du dimanche/);
  const start = listEvents(run.id).find((e) => e.type === 'debut')!;
  assert.match(String((start.data as { extra?: string }).extra), /Course du dimanche/);

  // Le nouveau résultat est devenu la référence.
  assert.equal((await checkWatch('coach', { claudeCall: claude })).outcome, 'rien');
});

test('du nouveau pendant que l’agent travaille : rien n’est perdu, il est lancé à la vérification suivante', async () => {
  createNote({ scope: 'global', title: 'Course du mardi', content: 'Fractionné', author: 'moi' });
  let release!: () => void;
  const busy = startRun('coach', { trigger: 'manuel', claudeCall: () => new Promise((resolve) => (release = () => resolve(done('fini')))) });
  const before = getWatchState('coach')!.seen;
  let state = await checkWatch('coach', { claudeCall: claude });
  assert.equal(state.outcome, 'occupe');
  assert.equal(state.seen, before, 'la référence n’avance pas');
  release();
  await busy.done;
  state = await checkWatch('coach', { claudeCall: claude });
  assert.equal(state.outcome, 'lance');
  await new Promise((resolve) => setTimeout(resolve, 50));
});

test('un outil qui n’est plus en lecture : erreur visible, la référence reste ; changer d’outil repart de zéro', async () => {
  const before = getWatchState('coach')!.seen;
  setAgentToolSettings('coach', [{ key: 'harnais:carnet_chercher', access: 'ecriture' }]);
  const state = await checkWatch('coach', { claudeCall: claude });
  assert.equal(state.outcome, 'erreur');
  assert.match(state.message!, /n’est plus un outil en lecture/);
  assert.equal(state.seen, before);
  setAgentToolSettings('coach', []);

  saveSettings(getReadyAgent('coach'), { task: 'Autre tâche' });
  assert.equal(getWatchState('coach')?.seen, before, 'un autre réglage ne touche pas à la référence');
  saveSettings(getReadyAgent('coach'), { watch: { tool: 'carnet_chercher', input: { texte: 'fractionné' } } });
  assert.equal(getWatchState('coach'), null, 'autres paramètres : nouvelle référence à la prochaine vérification');
  assert.equal((await checkWatch('coach', { claudeCall: claude })).outcome, 'reference');

  saveSettings(getReadyAgent('coach'), { watch: null });
  assert.equal(getSettings(getReadyAgent('coach')).watch, null);
  await assert.rejects(async () => checkWatch('coach'), /ne surveille aucun outil/);
});
