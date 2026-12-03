// Reprendre une exécution de scénario en échec, arrêtée ou coupée : les étapes réussies gardent leur résultat (rien
// n'est relancé ni repayé), l'étape en échec et sa suite repartent ; ses fichiers sont gardés 24 heures pour cela.
// Avec un faux Claude : aucun appel réseau.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { before, test } from 'node:test';
import type { BetaMessage, ClaudeParams } from '../src/core/types.ts';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-scenarios-reprise-'));
globalThis.fetch = (async () => {
  throw new Error('aucun appel réseau dans ce test');
}) as typeof fetch;

const { default: Fastify } = await import('fastify');
const { ZodError } = await import('zod');
const { loadAgents, createAgent } = await import('../src/core/registry.ts');
const { setAgentToolSettings } = await import('../src/core/toolsources.ts');
const { db, now } = await import('../src/core/db.ts');
const { getApproval } = await import('../src/core/approvals.ts');
const { cancelScenarioRun, createScenario, getScenarioRun, resumePlan, resumeScenarioRun, startScenario, stepRuns } = await import('../src/core/scenarios.ts');
const { filesOfScenarioRun, purgeSettledFiles, setKeepForResume } = await import('../src/core/run-files.ts');
const { setQuestionTimeout } = await import('../src/core/questions.ts');
const { setPushSender } = await import('../src/core/push.ts');
const { registerScenariosApi } = await import('../src/api-scenarios.ts');
type Link = import('../src/core/scenario-graph.ts').ScenarioLink;
type Step = import('../src/core/scenario-graph.ts').ScenarioStep;

const message = (stop: BetaMessage['stop_reason'], content: unknown[]) =>
  ({
    id: 'm',
    type: 'message',
    role: 'assistant',
    model: 'claude-opus-5-5',
    content,
    stop_reason: stop,
    stop_details: null,
    usage: { input_tokens: 10, output_tokens: 5 },
  }) as unknown as BetaMessage;
const reply = (text: string) => message('end_turn', [{ type: 'text', text }]);
/** Des outils les uns après les autres (un par tour), puis la réponse finale. */
const tools = (params: ClaudeParams, calls: Array<[string, unknown]>, text: string) => {
  const turn = (params.messages.length - 1) / 2;
  const next = calls[turn];
  return next ? message('tool_use', [{ type: 'tool_use', id: `t${turn}`, name: next[0], input: next[1] }]) : reply(text);
};
const firstText = (params: ClaudeParams) => {
  const content = params.messages[0]!.content ?? '';
  return typeof content === 'string' ? content : content.map((b) => ('text' in b ? b.text : '')).join('');
};
const lastToolResult = (params: ClaudeParams) => JSON.stringify(params.messages.at(-1)!.content);
const tick = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (condition: () => boolean) => {
  for (let i = 0; i < 200 && !condition(); i++) await tick();
};

/** Un scénario à partir d'étapes courtes : [id, agent, consigne] (agent « ? » : une étape Demander). */
const scenario = (steps: Array<[string, string, string, Partial<Step>?]>, links: Link[]) =>
  createScenario({
    name: 'Candidatures',
    goal: 'Le but.',
    steps: steps.map(([id, agent, task, more]) => (agent === '?' ? { id, kind: 'demander' as const, agent: '', task, ...more } : { id, agent, task, ...more })),
    links,
    maxCost: null,
    enabled: false,
    schedule: null,
  });
const link = (from: string, to: string, when: Link['when'] = 'termine', more: Partial<Link> = {}): Link => ({ from, to, when, ...more });
const byStep = (scenarioRunId: number) => stepRuns(scenarioRunId).map((r) => [r.scenario_step, r.status]);

/** Un faux Claude qui compte ses lancements par consigne (le premier mot de la tâche de l'étape). */
function counted(answer: (step: string, params: ClaudeParams) => BetaMessage | Promise<BetaMessage>) {
  const calls: Record<string, number> = {};
  const claude = async (params: ClaudeParams) => {
    const step = firstText(params).split(/\s/)[0]!;
    if (params.messages.length === 1) calls[step] = (calls[step] ?? 0) + 1;
    return answer(step, params);
  };
  return { calls, claude };
}

const FILE_TOOLS = ['fichiers_disponibles', 'fichier_lire', 'fichier_ecrire'].map((name) => ({ key: `pack:fichiers-travail:${name}`, access: 'lecture' as const }));

before(async () => {
  await loadAgents();
  for (const id of ['offres', 'lettre', 'relecture', 'alerte', 'envoi']) {
    await createAgent({ id, name: id.charAt(0).toUpperCase() + id.slice(1), description: `${id}.`, harness: 'modele', instructions: 'x' });
    setAgentToolSettings(id, FILE_TOOLS);
  }
  setPushSender(async () => {});
});

test('reprendre : l’étape réussie garde son résultat sans être relancée, l’étape en échec et la suite repartent', async () => {
  const s = scenario(
    [
      ['a', 'offres', 'Cherche'],
      ['b', 'lettre', 'Écris'],
      ['c', 'envoi', 'Envoie'],
    ],
    [link('a', 'b'), link('b', 'c')],
  );
  let broken = true;
  let brief = '';
  const { calls, claude } = counted((step, params) => {
    if (step === 'Cherche') return reply('Trois offres chez Acme.');
    if (step === 'Écris') {
      if (broken) throw new Error('Service de rédaction en panne');
      brief = firstText(params);
      return reply('Lettre écrite.');
    }
    return reply('Envoyée.');
  });
  const first = await startScenario(s.id, { trigger: 'manuel', claudeCall: claude }).done;
  assert.equal(first.status, 'erreur');
  assert.deepEqual(calls, { Cherche: 1, Écris: 1 });

  const plan = resumePlan(first);
  assert.deepEqual([plan.refus, plan.redo, plan.kept, plan.pendingApprovals], [null, ['b'], ['a'], 0]);

  broken = false;
  const { scenarioRunId, done } = resumeScenarioRun(first.id, { claudeCall: claude });
  assert.equal(scenarioRunId, first.id, 'la même exécution continue');
  assert.throws(() => resumeScenarioRun(first.id), /en cours/, 'deux reprises coup sur coup : la seconde est refusée');
  const run = await done;
  assert.equal(run.status, 'termine', run.error ?? '');
  assert.equal(run.error, null);
  assert.deepEqual(calls, { Cherche: 1, Écris: 2, Envoie: 1 }, 'Offres n’est pas relancée');
  assert.match(brief, /Trois offres chez Acme\./, 'l’étape refaite reçoit le résultat gardé');
  assert.deepEqual(byStep(run.id), [
    ['a', 'termine'],
    ['b', 'erreur'],
    ['b', 'termine'],
    ['c', 'termine'],
  ]);
  assert.ok(run.state!.trace.some((t) => t.text === 'Reprise : l’étape 2 (Lettre) repart ; l’étape 1 (Offres) garde son résultat.'));
  // Terminée : plus rien à reprendre.
  assert.throws(() => resumeScenarioRun(run.id), /Seule une exécution en échec, arrêtée ou coupée se reprend/);
});

test('un échec rattrapé par sa suite « en cas d’échec » et une branche parallèle réussie ne sont pas refaits', async () => {
  const s = scenario(
    [
      ['a', 'offres', 'Cherche'],
      ['b', 'lettre', 'Écris'],
      ['r', 'alerte', 'Préviens'],
      ['p', 'relecture', 'Relis'],
      ['c', 'envoi', 'Envoie'],
    ],
    [link('a', 'b'), link('a', 'r', 'erreur'), link('b', 'c'), link('r', 'c'), link('p', 'c')],
  );
  let broken = true;
  const { calls, claude } = counted((step) => {
    if (step === 'Cherche') throw new Error('Site des offres en panne');
    if (step === 'Envoie' && broken) throw new Error('Messagerie en panne');
    return reply(`${step} : fait.`);
  });
  const first = await startScenario(s.id, { trigger: 'manuel', claudeCall: claude }).done;
  assert.equal(first.status, 'erreur');
  const plan = resumePlan(first);
  assert.deepEqual([plan.redo, plan.kept], [['c'], ['a', 'r', 'p']]);

  broken = false;
  const run = await resumeScenarioRun(first.id, { claudeCall: claude }).done;
  assert.equal(run.status, 'termine', run.error ?? '');
  assert.deepEqual(calls, { Cherche: 1, Préviens: 1, Relis: 1, Envoie: 2 });
  assert.equal(run.state!.steps.b!.status, 'ignoree', 'la branche non prise reste ignorée');
});

test('les fichiers d’un scénario en échec sont gardés 24 heures pour la reprise, puis effacés', async () => {
  const s = scenario(
    [
      ['a', 'lettre', 'Écris'],
      ['b', 'envoi', 'Envoie'],
    ],
    [link('a', 'b')],
  );
  let broken = true;
  let read = '';
  const { calls, claude } = counted((step, params) => {
    if (step === 'Écris') return tools(params, [['fichier_ecrire', { nom: 'lettre.md', contenu: 'Madame, Monsieur, voici ma candidature.' }]], 'Écrite.');
    if (broken) throw new Error('Messagerie en panne');
    if (params.messages.length > 1) read = lastToolResult(params);
    return tools(params, [['fichier_lire', { nom: 'lettre.md' }]], 'Envoyée.');
  });
  const first = await startScenario(s.id, { trigger: 'manuel', claudeCall: claude }).done;
  assert.equal(first.status, 'erreur');
  assert.deepEqual(
    filesOfScenarioRun(first.id).map((f) => [f.name, f.purged_at]),
    [['lettre.md', null]],
    'gardée : l’étape qui l’a écrite ne sera pas refaite',
  );
  const keptUntil = resumePlan(first).filesUntil!;
  assert.ok(Math.abs(Date.parse(keptUntil) - Date.parse(first.ended_at!) - 24 * 3600_000) < 1000, 'gardés 24 heures après la fin');

  broken = false;
  const run = await resumeScenarioRun(first.id, { claudeCall: claude }).done;
  assert.equal(run.status, 'termine', run.error ?? '');
  assert.deepEqual(calls, { Écris: 1, Envoie: 2 });
  assert.match(read, /Madame, Monsieur, voici ma candidature\./, 'la lettre gardée arrive à l’étape reprise');
  assert.ok(filesOfScenarioRun(run.id)[0]!.purged_at, 'terminé : effacés tout de suite, comme avant');

  // Une autre exécution en échec, jamais reprise : la tâche horaire efface ses fichiers une fois le délai passé.
  broken = true;
  const failed = await startScenario(s.id, { trigger: 'manuel', claudeCall: claude }).done;
  assert.equal(filesOfScenarioRun(failed.id)[0]!.purged_at, null);
  purgeSettledFiles();
  assert.equal(filesOfScenarioRun(failed.id)[0]!.purged_at, null, 'encore dans les 24 heures');
  setKeepForResume(0);
  try {
    purgeSettledFiles();
  } finally {
    setKeepForResume(24 * 3600_000);
  }
  assert.ok(filesOfScenarioRun(failed.id)[0]!.purged_at);
  // Ses fichiers effacés, l'étape qui les a écrits ne peut plus servir la suite : la reprise est refusée.
  assert.match(resumePlan(getScenarioRun(failed.id)!).refus!, /Les fichiers de l’étape 1 \(Lettre\) ont été effacés : relance le scénario en entier\./);
  assert.throws(() => resumeScenarioRun(failed.id), /ont été effacés/);
});

test('arrêtée en route, elle se reprend aussi ; les actions en attente de l’étape qui repart sont refusées', async () => {
  const s = scenario(
    [
      ['a', 'offres', 'Cherche'],
      ['b', 'lettre', 'Écris'],
    ],
    [link('a', 'b')],
  );
  let hang = true;
  const { calls, claude } = counted((step) => {
    if (step === 'Écris' && hang) return new Promise<BetaMessage>(() => {});
    return reply(`${step} : fait.`);
  });
  const signalled = async (params: ClaudeParams, signal: AbortSignal) =>
    Promise.race([claude(params), new Promise<BetaMessage>((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('arrêté'))))]);
  const { scenarioRunId, done } = startScenario(s.id, { trigger: 'manuel', claudeCall: signalled });
  await until(() => stepRuns(scenarioRunId).length === 2);
  // Une action « avec ton accord » demandée par l'étape en cours, encore en attente (données inventées).
  const writing = stepRuns(scenarioRunId)[1]!.id;
  const { lastInsertRowid } = db()
    .prepare("INSERT INTO approvals (run_id, agent_id, tool, input, summary, created_at) VALUES (?, 'lettre', 'mail_envoyer', '{}', ?, ?)")
    .run(writing, 'Envoyer « Candidature » à recrutement@exemple.fr', now());
  cancelScenarioRun(scenarioRunId);
  const first = await done;
  assert.equal(first.status, 'annule');

  const plan = resumePlan(first);
  assert.deepEqual([plan.redo, plan.kept, plan.pendingApprovals], [['b'], ['a'], 1]);
  hang = false;
  const run = await resumeScenarioRun(first.id, { claudeCall: signalled }).done;
  assert.equal(run.status, 'termine', run.error ?? '');
  assert.deepEqual(calls, { Cherche: 1, Écris: 2 });
  assert.equal(getApproval(Number(lastInsertRowid))!.status, 'refusee', 'l’étape refaite redemandera si besoin : pas deux envois');
  assert.ok(run.state!.trace.some((t) => t.text === '1 action en attente refusée : leur étape repart.'));
});

test('coupée par un redémarrage : l’étape qui tournait repart', async () => {
  const s = scenario(
    [
      ['a', 'offres', 'Cherche'],
      ['b', 'lettre', 'Écris'],
    ],
    [link('a', 'b')],
  );
  let broken = true;
  const { calls, claude } = counted((step) => {
    if (step === 'Écris' && broken) throw new Error('En panne');
    return reply('Fait.');
  });
  const first = await startScenario(s.id, { trigger: 'manuel', claudeCall: claude }).done;
  // Ce que laisse un redémarrage : l'exécution « coupée », l'étape restée « en cours » dans son état enregistré.
  const state = { ...first.state!, steps: { ...first.state!.steps, b: { ...first.state!.steps.b!, status: 'en_cours' as const, message: null } } };
  db().prepare("UPDATE scenario_runs SET status = 'interrompu', error = 'Coupée par un redémarrage du serveur', state = ? WHERE id = ?").run(JSON.stringify(state), first.id);

  const cut = getScenarioRun(first.id)!;
  assert.deepEqual([resumePlan(cut).redo, resumePlan(cut).kept], [['b'], ['a']]);
  broken = false;
  const run = await resumeScenarioRun(first.id, { claudeCall: claude }).done;
  assert.equal(run.status, 'termine', run.error ?? '');
  assert.deepEqual(calls, { Cherche: 1, Écris: 2 });
});

test('une étape en échec au second tour d’une boucle repart avec la remarque reçue, et les tours continuent', async () => {
  const s = scenario(
    [
      ['a', 'lettre', 'Écris'],
      ['b', 'relecture', 'Relis'],
      ['c', 'envoi', 'Envoie'],
    ],
    [link('a', 'b'), link('b', 'a', 'choix', { choice: 'À refaire', max: 2 }), link('b', 'c', 'choix', { choice: 'Bonne' })],
  );
  let broken = true;
  let brief = '';
  const { calls, claude } = counted((step, params) => {
    if (step === 'Écris') {
      if (calls.Écris === 2 && broken) throw new Error('Service de rédaction en panne');
      brief = firstText(params);
      return reply('Lettre écrite.');
    }
    if (step === 'Relis') {
      const verdict = calls.Relis === 1 ? 'À refaire' : 'Bonne';
      return tools(params, [['scenario_choisir_suite', { suite: verdict }]], verdict === 'Bonne' ? 'Parfaite.' : 'Trop longue : trois paragraphes au plus.');
    }
    return reply('Envoyée.');
  });
  const first = await startScenario(s.id, { trigger: 'manuel', claudeCall: claude }).done;
  assert.equal(first.status, 'erreur');
  assert.deepEqual(resumePlan(first).redo, ['a']);

  broken = false;
  const run = await resumeScenarioRun(first.id, { claudeCall: claude }).done;
  assert.equal(run.status, 'termine', run.error ?? '');
  assert.match(brief, /Trop longue : trois paragraphes au plus\./, 'la remarque de la relecture, comme au tour où elle a échoué');
  assert.match(brief, /tour 1 sur 2/);
  assert.deepEqual(calls, { Écris: 3, Relis: 2, Envoie: 1 });
});

test('une boucle qui a fait ses tours sans aboutir : rien à reprendre, l’échec reste', async () => {
  const s = scenario(
    [
      ['a', 'lettre', 'Écris'],
      ['b', 'relecture', 'Relis'],
      ['c', 'envoi', 'Envoie'],
    ],
    [link('a', 'b'), link('b', 'a', 'choix', { choice: 'À refaire', max: 1 }), link('b', 'c', 'choix', { choice: 'Bonne' })],
  );
  const { claude } = counted((step, params) =>
    step === 'Relis' ? tools(params, [['scenario_choisir_suite', { suite: 'À refaire' }]], 'Toujours pas.') : reply('Fait.'),
  );
  const first = await startScenario(s.id, { trigger: 'manuel', claudeCall: claude }).done;
  assert.equal(first.status, 'erreur');
  assert.match(first.error!, /sans aboutir/);
  assert.match(resumePlan(first).refus!, /Rien à reprendre/);
  assert.throws(() => resumeScenarioRun(first.id, { claudeCall: claude }), /Rien à reprendre/);
  const after = getScenarioRun(first.id)!;
  assert.deepEqual([after.status, after.error], [first.status, first.error], 'l’échec et son message restent');
});

test('l’API : ce que ferait la reprise, la reprise, et ses refus', async () => {
  const app = Fastify();
  app.setErrorHandler((error, _req, res) => {
    if (error instanceof ZodError) return res.status(400).send({ error: 'invalide' });
    return res.status((error as { statusCode?: number }).statusCode ?? 500).send({ error: (error as Error).message });
  });
  await registerScenariosApi(app);
  // L'étape qui repart est une question (Demander) : la reprise par l'API n'appelle pas Claude, elle attend ta réponse.
  const s = scenario(
    [
      ['a', 'lettre', 'Écris'],
      ['q', '?', 'On l’envoie ?'],
    ],
    [link('a', 'q')],
  );
  const { calls, claude } = counted(() => reply('Lettre écrite.'));
  setQuestionTimeout(40);
  const first = await startScenario(s.id, { trigger: 'manuel', claudeCall: claude }).done;
  setQuestionTimeout(60_000);
  assert.deepEqual([first.status, first.error], ['erreur', 'L’étape 2 (Demander) : Pas de réponse à temps.']);

  const shown = (await app.inject({ method: 'GET', url: `/api/scenario-runs/${first.id}` })).json();
  assert.deepEqual([shown.resume.refus, shown.resume.redo, shown.resume.kept], [null, ['q'], ['a']]);
  assert.equal((await app.inject({ method: 'POST', url: '/api/scenario-runs/99999/resume' })).statusCode, 404);

  const resumed = await app.inject({ method: 'POST', url: `/api/scenario-runs/${first.id}/resume` });
  assert.deepEqual(resumed.json(), { scenarioRunId: first.id });
  const again = await app.inject({ method: 'POST', url: `/api/scenario-runs/${first.id}/resume` });
  assert.equal(again.statusCode, 409);
  assert.match(again.json().error, /en cours/);
  assert.equal((await app.inject({ method: 'GET', url: `/api/scenario-runs/${first.id}` })).json().resume, null, 'en cours : rien à proposer');
  cancelScenarioRun(first.id);
  await until(() => getScenarioRun(first.id)!.status !== 'en_cours');
  assert.equal(getScenarioRun(first.id)!.status, 'annule');
  assert.deepEqual(calls, { Écris: 1 }, 'la lettre n’est pas réécrite');

  const simple = scenario([['a', 'lettre', 'Écris']], []);
  const ok = await startScenario(simple.id, { trigger: 'manuel', claudeCall: claude }).done;
  assert.equal(ok.status, 'termine');
  assert.equal((await app.inject({ method: 'GET', url: `/api/scenario-runs/${ok.id}` })).json().resume, null, 'terminée : rien à proposer');
  const refused = await app.inject({ method: 'POST', url: `/api/scenario-runs/${ok.id}/resume` });
  assert.equal(refused.statusCode, 409);
  await app.close();
});
