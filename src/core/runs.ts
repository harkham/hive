// Accès aux exécutions (table runs).
import { costUsd, type Usage } from './cost.ts';
import { db, now } from './db.ts';
import type { Trigger } from './types.ts';

export type RunStatus = 'en_cours' | 'termine' | 'erreur' | 'annule' | 'interrompu';

export interface Run {
  id: number;
  agent_id: string;
  trigger: Trigger;
  task: string;
  dry_run: number;
  status: RunStatus;
  result: string | null;
  error: string | null;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  cost_usd: number;
  started_at: string;
  ended_at: string | null;
  /** Le message du chat dont vient cette exécution. */
  conversation_id: number | null;
  /** L'exécution qui a confié cette tâche (délégation d'un agent à un autre). */
  parent_run_id: number | null;
  /** L'exécution de scénario dont elle est une étape, et l'id de cette étape. */
  scenario_run_id: number | null;
  scenario_step: string | null;
  /** Pour chaque : l'élément traité (0, 1, 2…). */
  scenario_item: number | null;
}

export function insertRun(input: {
  agentId: string;
  trigger: Trigger;
  task: string;
  dryRun: boolean;
  conversationId?: number;
  parentRunId?: number;
  scenario?: { runId: number; step: string; item?: number };
}): number {
  const { lastInsertRowid } = db()
    .prepare(
      `INSERT INTO runs (agent_id, trigger, task, dry_run, status, started_at, conversation_id, parent_run_id, scenario_run_id, scenario_step,
         scenario_item)
       VALUES (?, ?, ?, ?, 'en_cours', ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.agentId,
      input.trigger,
      input.task,
      input.dryRun ? 1 : 0,
      now(),
      input.conversationId ?? null,
      input.parentRunId ?? null,
      input.scenario?.runId ?? null,
      input.scenario?.step ?? null,
      input.scenario?.item ?? null,
    );
  return Number(lastInsertRowid);
}

/** Les messages d'une conversation : une exécution par message envoyé, dans l'ordre. */
export function conversationRuns(conversationId: number): Run[] {
  return db().prepare('SELECT * FROM runs WHERE conversation_id = ? ORDER BY id').all(conversationId) as unknown as Run[];
}

/** Les tâches confiées à d'autres agents par une exécution. */
export function childRuns(parentRunId: number): Run[] {
  return db().prepare('SELECT * FROM runs WHERE parent_run_id = ? ORDER BY id').all(parentRunId) as unknown as Run[];
}

export function finishRun(id: number, status: RunStatus, result: string | null, error: string | null): void {
  db().prepare('UPDATE runs SET status = ?, result = ?, error = ?, ended_at = ? WHERE id = ?').run(status, result, error, now(), id);
}

/** cost : 0 pour ce que consomme l'abonnement de Claude Code, qui n'est pas facturé au token. */
export function addUsage(id: number, model: string, usage: Usage, cost = costUsd(model, usage)): void {
  db()
    .prepare(
      `UPDATE runs SET input_tokens = input_tokens + ?, output_tokens = output_tokens + ?, cache_read_tokens = cache_read_tokens + ?,
         cache_write_tokens = cache_write_tokens + ?, cost_usd = cost_usd + ? WHERE id = ?`,
    )
    .run(
      usage.input_tokens,
      usage.output_tokens,
      usage.cache_read_input_tokens ?? 0,
      usage.cache_creation_input_tokens ?? 0,
      cost,
      id,
    );
}

export function getRun(id: number): Run | undefined {
  return db().prepare('SELECT * FROM runs WHERE id = ?').get(id) as unknown as Run | undefined;
}

export function listRuns(options: { agentId?: string; limit?: number } = {}): Run[] {
  const limit = Math.min(options.limit ?? 50, 500);
  if (options.agentId) {
    return db().prepare('SELECT * FROM runs WHERE agent_id = ? ORDER BY id DESC LIMIT ?').all(options.agentId, limit) as unknown as Run[];
  }
  return db().prepare('SELECT * FROM runs ORDER BY id DESC LIMIT ?').all(limit) as unknown as Run[];
}

export function lastRun(agentId: string): Run | undefined {
  return db().prepare('SELECT * FROM runs WHERE agent_id = ? ORDER BY id DESC LIMIT 1').get(agentId) as unknown as Run | undefined;
}

/** Au démarrage : une exécution restée « en cours » a été coupée par un redémarrage. */
export function markInterruptedRuns(): void {
  db().prepare("UPDATE runs SET status = 'interrompu', ended_at = ? WHERE status = 'en_cours'").run(now());
}

/** Le 1er du mois à minuit (heure du serveur) : le début des comptes du mois. */
export function monthStart(): string {
  const today = new Date();
  return new Date(today.getFullYear(), today.getMonth(), 1).toISOString();
}

/** Ce que chaque agent a coûté depuis le début du mois (une tâche confiée compte pour l'agent qui l'a faite). */
export function monthCosts(): Map<string, { cost: number; runs: number }> {
  const rows = db()
    .prepare('SELECT agent_id, coalesce(sum(cost_usd), 0) AS cost, count(*) AS runs FROM runs WHERE started_at >= ? GROUP BY agent_id')
    .all(monthStart()) as Array<{ agent_id: string; cost: number; runs: number }>;
  return new Map(rows.map((r) => [r.agent_id, { cost: r.cost, runs: r.runs }]));
}

export function agentMonthCost(agentId: string): number {
  return (
    db().prepare('SELECT coalesce(sum(cost_usd), 0) AS cost FROM runs WHERE agent_id = ? AND started_at >= ?').get(agentId, monthStart()) as { cost: number }
  ).cost;
}

export function stats(): { runsToday: number; errorsToday: number; costMonth: number } {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const month = new Date(monthStart());
  const day = db()
    .prepare("SELECT count(*) AS runs, sum(status = 'erreur') AS errors FROM runs WHERE started_at >= ?")
    .get(today.toISOString()) as { runs: number; errors: number | null };
  const cost = db().prepare('SELECT coalesce(sum(cost_usd), 0) AS cost FROM runs WHERE started_at >= ?').get(month.toISOString()) as {
    cost: number;
  };
  return { runsToday: day.runs, errorsToday: day.errors ?? 0, costMonth: cost.cost };
}
