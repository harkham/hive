// Réglages modifiables depuis l'interface. Tant qu'un agent n'a jamais été réglé, ses valeurs par défaut
// (defaults du harnais, et la tâche de agent.json) s'appliquent ; ensuite la base fait foi.
import { db, now, parseJson } from './db.ts';
import type { ReadyAgent } from './registry.ts';
import type { AfterRule, AgentSettings, Effort, WatchConfig } from './types.ts';

interface Row {
  enabled: number;
  schedule: string | null;
  model: string | null;
  effort: string | null;
  task: string | null;
  watch: string | null;
  monthly_budget: number | null;
  after_runs: string | null;
}

export function getSettings(agent: ReadyAgent): AgentSettings {
  const d = agent.def.defaults;
  const row = db().prepare('SELECT * FROM agent_settings WHERE agent_id = ?').get(agent.id) as Row | undefined;
  if (!row) return { enabled: false, schedule: d.schedule ?? null, model: d.model, effort: d.effort, task: d.task, watch: null, monthlyBudget: null, after: [] };
  return {
    enabled: row.enabled === 1,
    schedule: row.schedule,
    model: row.model ?? d.model,
    effort: (row.effort as Effort | null) ?? d.effort,
    task: row.task ?? d.task,
    watch: parseJson<WatchConfig>(row.watch) ?? null,
    monthlyBudget: row.monthly_budget,
    after: parseJson<AfterRule[]>(row.after_runs) ?? [],
  };
}

export function saveSettings(agent: ReadyAgent, patch: Partial<AgentSettings>): AgentSettings {
  const previous = getSettings(agent);
  const next = { ...previous, ...patch };
  const watch = next.watch ? JSON.stringify(next.watch) : null;
  db()
    .prepare(
      `INSERT INTO agent_settings (agent_id, enabled, schedule, model, effort, task, watch, monthly_budget, after_runs, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (agent_id) DO UPDATE SET enabled = excluded.enabled, schedule = excluded.schedule, model = excluded.model,
         effort = excluded.effort, task = excluded.task, watch = excluded.watch, monthly_budget = excluded.monthly_budget,
         after_runs = excluded.after_runs, updated_at = excluded.updated_at`,
    )
    .run(
      agent.id,
      next.enabled ? 1 : 0,
      next.schedule || null,
      next.model,
      next.effort,
      next.task,
      watch,
      next.monthlyBudget ?? null,
      next.after.length > 0 ? JSON.stringify(next.after) : null,
      now(),
    );
  // Autre outil ou autres paramètres : l'ancienne référence ne vaut plus, la prochaine vérification en prend une nouvelle.
  if (watch !== (previous.watch ? JSON.stringify(previous.watch) : null)) {
    db().prepare('UPDATE agent_settings SET watch_state = NULL WHERE agent_id = ?').run(agent.id);
  }
  return getSettings(agent);
}
