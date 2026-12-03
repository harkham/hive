// File « À valider » : les appels d'outils marqués access: 'validation' attendent ici ta décision.
import { db, now, parseJson } from './db.ts';

export interface Approval {
  id: number;
  run_id: number | null;
  agent_id: string;
  tool: string;
  input: unknown;
  summary: string | null;
  status: 'en_attente' | 'acceptee' | 'refusee' | 'echec';
  result: string | null;
  created_at: string;
  decided_at: string | null;
}

type Row = Omit<Approval, 'input'> & { input: string };
const fromRow = (row: Row): Approval => ({ ...row, input: parseJson(row.input) });

export function createApproval(input: {
  runId: number | null;
  agentId: string;
  tool: string;
  input: unknown;
  summary?: string | null;
}): Approval {
  const { lastInsertRowid } = db()
    .prepare('INSERT INTO approvals (run_id, agent_id, tool, input, summary, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(input.runId, input.agentId, input.tool, JSON.stringify(input.input), input.summary ?? null, now());
  return getApproval(Number(lastInsertRowid))!;
}

export function getApproval(id: number): Approval | undefined {
  const row = db().prepare('SELECT * FROM approvals WHERE id = ?').get(id) as Row | undefined;
  return row && fromRow(row);
}

export function listApprovals(status?: Approval['status']): Approval[] {
  const rows = status
    ? db().prepare('SELECT * FROM approvals WHERE status = ? ORDER BY id DESC LIMIT 200').all(status)
    : db().prepare('SELECT * FROM approvals ORDER BY id DESC LIMIT 200').all();
  return (rows as Row[]).map(fromRow);
}

/** Les demandes de ces exécutions (un message du chat et les tâches qu'il a confiées), dans l'ordre. */
export function approvalsOfRuns(runIds: number[]): Approval[] {
  if (runIds.length === 0) return [];
  const rows = db()
    .prepare(`SELECT * FROM approvals WHERE run_id IN (${runIds.map(() => '?').join(', ')}) ORDER BY id`)
    .all(...runIds);
  return (rows as Row[]).map(fromRow);
}

export function countPendingApprovals(): number {
  return (db().prepare("SELECT count(*) AS n FROM approvals WHERE status = 'en_attente'").get() as { n: number }).n;
}

export function decideApproval(id: number, status: 'acceptee' | 'refusee' | 'echec', result: string | null): Approval {
  db().prepare('UPDATE approvals SET status = ?, result = ?, decided_at = ? WHERE id = ?').run(status, result, now(), id);
  return getApproval(id)!;
}
