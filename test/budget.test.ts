// Le plafond de dépenses par agent, avec un faux Claude et un faux service de push : aucun appel réseau.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { before, test } from 'node:test';
import type { BetaMessage } from '../src/core/types.ts';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-plafond-'));

const { loadAgents, getReadyAgent } = await import('../src/core/registry.ts');
const { saveSettings } = await import('../src/core/settings.ts');
const { startRun } = await import('../src/core/runner.ts');
const { listRuns, agentMonthCost } = await import('../src/core/runs.ts');
const { onSchedule } = await import('../src/core/scheduler.ts');
const { checkWatch } = await import('../src/core/watch.ts');
const { createNote } = await import('../src/core/notes.ts');
const { saveDevice, setPushSender } = await import('../src/core/push.ts');

// Une réponse chère : 100 000 tokens lus avec Opus, bien plus que le plafond de 5 centimes.
const costly = async () =>
  ({
    id: 'm',
    type: 'message',
    role: 'assistant',
    model: 'claude-opus-5-5',
    content: [{ type: 'text', text: 'Fait.' }],
    stop_reason: 'end_turn',
    stop_details: null,
    usage: { input_tokens: 100_000, output_tokens: 10 },
  }) as unknown as BetaMessage;

const sent: Array<{ title: string; body: string; tag?: string }> = [];
before(async () => {
  await loadAgents();
  setPushSender(async (_subscription, payload) => {
    sent.push(JSON.parse(payload));
  });
  saveDevice({ endpoint: 'https://push.example/telephone', keys: { p256dh: 'p', auth: 'a' }, label: 'Android', topics: ['erreur'] });
  saveSettings(getReadyAgent('carnet'), { monthlyBudget: 0.05, enabled: true, schedule: '0 8 * * *' });
});
const flush = () => new Promise((resolve) => setTimeout(resolve, 20));

test('plafond dépassé : la requête suivante est refusée, l’exécution s’arrête, une seule notification par mois', async () => {
  const first = await startRun('carnet', { trigger: 'manuel', task: 'Range', claudeCall: costly }).done;
  assert.equal(first.status, 'termine', 'sous le plafond au départ : elle va au bout');
  assert.ok(agentMonthCost('carnet') > 0.05);

  let calls = 0;
  const blocked = await startRun('carnet', {
    trigger: 'manuel',
    task: 'Encore',
    claudeCall: async () => {
      calls++;
      return costly();
    },
  }).done;
  assert.equal(blocked.status, 'erreur');
  assert.match(blocked.error!, /Plafond mensuel atteint : 0,\d\d \$ dépensés ce mois-ci, pour un plafond de 0,05 \$/);
  assert.equal(calls, 0, 'aucune requête envoyée à Claude');
  await flush();
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.title, 'Carnet : plafond atteint');
  assert.equal(sent[0]!.tag, 'plafond-carnet');

  await startRun('carnet', { trigger: 'manuel', task: 'Et encore', claudeCall: costly }).done;
  await flush();
  assert.equal(sent.length, 1, 'pas de deuxième notification ce mois-ci');
});

test('échéance planifiée d’un agent au plafond : aucune exécution créée', () => {
  const before = listRuns({ agentId: 'carnet' }).length;
  onSchedule('carnet');
  assert.equal(listRuns({ agentId: 'carnet' }).length, before);
});

test('nouveauté pendant le plafond : gardée pour plus tard, lancée une fois le plafond relevé', async () => {
  saveSettings(getReadyAgent('carnet'), { watch: { tool: 'carnet_chercher', input: { texte: 'course' } } });
  assert.equal((await checkWatch('carnet', { claudeCall: costly })).outcome, 'reference');
  createNote({ scope: 'global', title: 'Course du dimanche', content: '12 km', author: 'moi' });
  const blocked = await checkWatch('carnet', { claudeCall: costly });
  assert.equal(blocked.outcome, 'plafond');
  assert.match(blocked.message!, /Plafond mensuel atteint/);

  saveSettings(getReadyAgent('carnet'), { monthlyBudget: 100 });
  const launched = await checkWatch('carnet', { claudeCall: costly });
  assert.equal(launched.outcome, 'lance', 'la référence n’avait pas avancé : la nouveauté est encore là');
  await new Promise((resolve) => setTimeout(resolve, 50));
});

test('récapitulatif du mois : chaque agent, ce qu’il a coûté et son plafond', async () => {
  const { default: Fastify } = await import('fastify');
  const { registerApi } = await import('../src/api.ts');
  const app = Fastify();
  await registerApi(app);
  const res = (await app.inject({ method: 'GET', url: '/api/couts' })).json() as {
    total: number;
    agents: Array<{ id: string; spent: number; budget: number | null; runs: number }>;
  };
  const carnet = res.agents.find((a) => a.id === 'carnet')!;
  assert.equal(carnet.budget, 100);
  assert.ok(carnet.spent > 0.05 && carnet.runs >= 3);
  assert.ok(Math.abs(res.total - res.agents.reduce((sum, a) => sum + a.spent, 0)) < 1e-9);
});
