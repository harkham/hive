// Routes des scénarios (src/core/scenarios.ts) : les composer, les lancer, suivre leurs exécutions.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { getAgent } from './core/registry.ts';
import {
  cancelScenarioRun,
  createScenario,
  deleteScenario,
  getScenario,
  getScenarioRun,
  lastScenarioRun,
  listScenarioRuns,
  listScenarios,
  runningScenarioRun,
  startScenario,
  stepRuns,
  updateScenario,
  waitingFor,
  type Scenario,
  type ScenarioInput,
} from './core/scenarios.ts';
import { nextScenarioRunOf, previewSchedule, refreshSchedules } from './core/scheduler.ts';

const Id = z.object({ id: z.coerce.number().int() });

const ScenarioBody = z.object({
  name: z.string().trim().min(1).max(80),
  goal: z.string().trim().min(1).max(8000),
  steps: z
    .array(
      z.object({
        id: z
          .string()
          .regex(/^[\w-]{1,32}$/)
          .optional(),
        agent: z.string().min(1),
        task: z.string().max(8000),
      }),
    )
    .min(1, 'Ajoute au moins une étape.')
    .max(12),
  enabled: z.boolean().default(false),
  schedule: z.string().trim().nullable().default(null),
});

const httpError = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });

/** Refuse un agent inconnu ou un horaire invalide, avant d'enregistrer. */
function check(input: ScenarioInput): ScenarioInput {
  for (const step of input.steps) if (!getAgent(step.agent)?.def) throw httpError(400, `Agent inconnu : ${step.agent}`);
  if (input.schedule) {
    const preview = previewSchedule(input.schedule);
    if ('error' in preview) throw httpError(400, `Horaire invalide : ${preview.error}`);
  }
  return input;
}

const summary = (scenario: Scenario) => ({
  ...scenario,
  runningRunId: runningScenarioRun(scenario.id),
  lastRun: lastScenarioRun(scenario.id) ?? null,
  nextRun: nextScenarioRunOf(scenario.id),
});

function found(id: number): Scenario {
  const scenario = getScenario(id);
  if (!scenario) throw httpError(404, `Scénario n°${id} introuvable`);
  return scenario;
}

export async function registerScenariosApi(app: FastifyInstance): Promise<void> {
  app.get('/api/scenarios', async () => listScenarios().map(summary));

  app.post('/api/scenarios', async (req) => {
    const scenario = createScenario(check(ScenarioBody.parse(req.body)));
    refreshSchedules();
    return summary(scenario);
  });

  app.get('/api/scenarios/:id', async (req) => {
    const scenario = found(Id.parse(req.params).id);
    return { ...summary(scenario), runs: listScenarioRuns(scenario.id) };
  });

  app.put('/api/scenarios/:id', async (req) => {
    const { id } = Id.parse(req.params);
    found(id);
    const scenario = updateScenario(id, check(ScenarioBody.parse(req.body)));
    refreshSchedules();
    return summary(scenario);
  });

  app.delete('/api/scenarios/:id', async (req) => {
    const { id } = Id.parse(req.params);
    found(id);
    try {
      deleteScenario(id);
    } catch (error) {
      throw httpError(409, error instanceof Error ? error.message : String(error));
    }
    refreshSchedules();
    return { ok: true };
  });

  app.post('/api/scenarios/:id/runs', async (req) => {
    const { id } = Id.parse(req.params);
    found(id);
    const { dryRun } = z.object({ dryRun: z.boolean().default(false) }).parse(req.body ?? {});
    try {
      return { scenarioRunId: startScenario(id, { trigger: 'manuel', dryRun }).scenarioRunId };
    } catch (error) {
      throw httpError(409, error instanceof Error ? error.message : String(error));
    }
  });

  // Une exécution de scénario : les étapes telles qu'au lancement, et l'exécution de chacune (avec ce qui t'y attend).
  app.get('/api/scenario-runs/:id', async (req) => {
    const { id } = Id.parse(req.params);
    const run = getScenarioRun(id);
    if (!run) throw httpError(404, `Exécution de scénario n°${id} introuvable`);
    const runs = stepRuns(id);
    const waiting = waitingFor(runs.map((r) => r.id));
    return { run, stepRuns: runs.map((r) => ({ ...r, waiting: waiting.get(r.id) ?? { approvals: 0, questions: 0 } })) };
  });

  app.post('/api/scenario-runs/:id/cancel', async (req) => ({ cancelled: cancelScenarioRun(Id.parse(req.params).id) }));
}
