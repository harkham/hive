// Planification : un job cron par agent activé qui a une expression de planification.
// Recalculé au démarrage et à chaque changement de réglages.
import { Cron } from 'croner';
import { config } from '../config.ts';
import { listAgents, type ReadyAgent } from './registry.ts';
import { isAgentRunning, startRun } from './runner.ts';
import { getSettings } from './settings.ts';
import { checkWatch } from './watch.ts';

const jobs = new Map<string, Cron>();

export function refreshSchedules(): void {
  for (const job of jobs.values()) job.stop();
  jobs.clear();
  for (const agent of listAgents()) {
    if (!agent.def) continue;
    const settings = getSettings(agent as ReadyAgent);
    if (!settings.enabled || !settings.schedule) continue;
    try {
      const job = new Cron(settings.schedule, { timezone: config.timezone, protect: true }, () => {
        // Pas deux exécutions planifiées du même agent en même temps.
        if (isAgentRunning(agent.id)) return;
        try {
          // Seulement s'il y a du nouveau : Hive appelle l'outil surveillé, et ne lance l'agent que si le résultat a changé.
          if (settings.watch) void checkWatch(agent.id).catch((error) => console.error(`[nouveauté] ${agent.id} : ${error instanceof Error ? error.message : error}`));
          else startRun(agent.id, { trigger: 'planifie' });
        } catch (error) {
          console.error(`[planification] ${agent.id} : ${error instanceof Error ? error.message : error}`);
        }
      });
      jobs.set(agent.id, job);
    } catch (error) {
      console.error(`[planification] ${agent.id} : ${error instanceof Error ? error.message : error}`);
    }
  }
}

export function nextRunOf(agentId: string): string | null {
  return jobs.get(agentId)?.nextRun()?.toISOString() ?? null;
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
