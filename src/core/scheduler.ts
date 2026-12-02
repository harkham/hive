// Planification : un job cron par agent activé qui a une expression de planification, et par scénario planifié.
// Recalculé au démarrage et à chaque changement de réglages ou de scénario.
import { Cron } from 'croner';
import { config } from '../config.ts';
import { budgetReached, budgetStatus } from './budget.ts';
import { getReadyAgent, listAgents, type ReadyAgent } from './registry.ts';
import { isAgentRunning, startRun } from './runner.ts';
import { isScenarioRunning, listScenarios, startScenario } from './scenarios.ts';
import { getSettings } from './settings.ts';
import { checkWatch } from './watch.ts';

const jobs = new Map<string, Cron>();
const scenarioJobs = new Map<number, Cron>();

export function refreshSchedules(): void {
  for (const job of [...jobs.values(), ...scenarioJobs.values()]) job.stop();
  jobs.clear();
  scenarioJobs.clear();
  for (const scenario of listScenarios()) {
    if (!scenario.enabled || !scenario.schedule) continue;
    try {
      scenarioJobs.set(scenario.id, new Cron(scenario.schedule, { timezone: config.timezone, protect: true }, () => onScenarioSchedule(scenario.id)));
    } catch (error) {
      console.error(`[planification] scénario n°${scenario.id} : ${error instanceof Error ? error.message : error}`);
    }
  }
  for (const agent of listAgents()) {
    if (!agent.def) continue;
    const settings = getSettings(agent as ReadyAgent);
    if (!settings.enabled || !settings.schedule) continue;
    try {
      const job = new Cron(settings.schedule, { timezone: config.timezone, protect: true }, () => onSchedule(agent.id));
      jobs.set(agent.id, job);
    } catch (error) {
      console.error(`[planification] ${agent.id} : ${error instanceof Error ? error.message : error}`);
    }
  }
}

/**
 * Une échéance de la planification : rien si l'agent travaille déjà (pas deux exécutions planifiées en même temps) ou
 * a atteint son plafond de dépenses (une notification par mois) ; sinon, la vérification « seulement s'il y a du
 * nouveau », ou le lancement.
 */
export function onSchedule(agentId: string): void {
  if (isAgentRunning(agentId)) return;
  try {
    const agent = getReadyAgent(agentId);
    const budget = budgetStatus(agent);
    if (budget.over) {
      budgetReached(agent, budget);
      return;
    }
    // Seulement s'il y a du nouveau : Hive appelle l'outil surveillé, et ne lance l'agent que si le résultat a changé.
    if (getSettings(agent).watch) void checkWatch(agentId).catch((error) => console.error(`[nouveauté] ${agentId} : ${error instanceof Error ? error.message : error}`));
    else startRun(agentId, { trigger: 'planifie' });
  } catch (error) {
    console.error(`[planification] ${agentId} : ${error instanceof Error ? error.message : error}`);
  }
}

export function nextRunOf(agentId: string): string | null {
  return jobs.get(agentId)?.nextRun()?.toISOString() ?? null;
}

/**
 * Une échéance d'un scénario : rien s'il tourne encore (pas deux à la fois). Ce qui l'empêche ensuite d'avancer (agent
 * occupé, plafond, agent supprimé) finit dans son exécution, avec une notification.
 */
export function onScenarioSchedule(scenarioId: number): void {
  if (isScenarioRunning(scenarioId)) return;
  try {
    startScenario(scenarioId, { trigger: 'planifie' });
  } catch (error) {
    console.error(`[planification] scénario n°${scenarioId} : ${error instanceof Error ? error.message : error}`);
  }
}

export function nextScenarioRunOf(scenarioId: number): string | null {
  return scenarioJobs.get(scenarioId)?.nextRun()?.toISOString() ?? null;
}

/** Les prochaines dates d'une expression cron, ou l'erreur si elle est invalide. */
export function previewSchedule(expression: string, count = 3): { next: string[] } | { error: string } {
  try {
    const job = new Cron(expression, { timezone: config.timezone, paused: true });
    const next = job.nextRuns(count).map((d) => d.toISOString());
    job.stop();
    return { next };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}
