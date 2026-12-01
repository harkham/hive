// Réglages modifiables depuis l'interface. Tant qu'un agent n'a jamais été réglé, ses valeurs par défaut
// (defaults du harnais, et la tâche de agent.json) s'appliquent ; ensuite la base fait foi.
import { db, now } from './db.ts';
import type { ReadyAgent } from './registry.ts';
import type { AgentSettings, Effort } from './types.ts';

interface Row {
  enabled: number;
  schedule: string | null;
  model: string | null;
  effort: string | null;
  task: string | null;
}

export function getSettings(agent: ReadyAgent): AgentSettings {
  const d = agent.def.defaults;
  const row = db().prepare('SELECT * FROM agent_settings WHERE agent_id = ?').get(agent.id) as Row | undefined;
  if (!row) return { enabled: false, schedule: d.schedule ?? null, model: d.model, effort: d.effort, task: d.task };
  return {
    enabled: row.enabled === 1,
    schedule: row.schedule,
    model: row.model ?? d.model,
    effort: (row.effort as Effort | null) ?? d.effort,
    task: row.task ?? d.task,
  };
}

export function saveSettings(agent: ReadyAgent, patch: Partial<AgentSettings>): AgentSettings {
  const next = { ...getSettings(agent), ...patch };
  db()
    .prepare(
      `INSERT INTO agent_settings (agent_id, enabled, schedule, model, effort, task, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (agent_id) DO UPDATE SET enabled = excluded.enabled, schedule = excluded.schedule, model = excluded.model,
         effort = excluded.effort, task = excluded.task, updated_at = excluded.updated_at`,
    )
    .run(agent.id, next.enabled ? 1 : 0, next.schedule || null, next.model, next.effort, next.task, now());
  return getSettings(agent);
}
