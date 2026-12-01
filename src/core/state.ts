// État technique d'un agent : petites valeurs qu'il garde d'une exécution à l'autre.
import { db, now, parseJson } from './db.ts';
import type { StateApi } from './types.ts';

export function stateFor(agentId: string): StateApi {
  return {
    get<T>(key: string): T | undefined {
      const row = db().prepare('SELECT value FROM agent_state WHERE agent_id = ? AND key = ?').get(agentId, key) as
        | { value: string }
        | undefined;
      return row ? parseJson<T>(row.value) : undefined;
    },
    set(key: string, value: unknown): void {
      db()
        .prepare(
          `INSERT INTO agent_state (agent_id, key, value, updated_at) VALUES (?, ?, ?, ?)
           ON CONFLICT (agent_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
        )
        .run(agentId, key, JSON.stringify(value), now());
    },
  };
}

export function listState(agentId: string): Array<{ key: string; value: unknown; updated_at: string }> {
  const rows = db().prepare('SELECT key, value, updated_at FROM agent_state WHERE agent_id = ? ORDER BY key').all(agentId) as Array<{
    key: string;
    value: string;
    updated_at: string;
  }>;
  return rows.map((row) => ({ ...row, value: parseJson(row.value) }));
}
