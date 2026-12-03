// Les conversations du chat. Chaque message que tu envoies lance une exécution de l'agent du chat (runs.conversation_id) ;
// l'historique au format de l'API est rangé ici, et le harnais le relit au message suivant (ctx.conversation).
import { db, now, parseJson } from './db.ts';
import { getAgent } from './registry.ts';
import type { BetaMessageParam, ConversationAbout, ConversationApi } from './types.ts';

export interface Conversation {
  id: number;
  agent_id: string;
  title: string;
  /** Ouverte depuis un rapport (« Discuter ») : l'exécution dont elle parle. */
  about_run_id: number | null;
  created_at: string;
  updated_at: string;
}

const COLUMNS = 'id, agent_id, title, about_run_id, created_at, updated_at';

export function createConversation(agentId: string, firstMessage: string, aboutRunId?: number): Conversation {
  // Le titre : le début du premier message, sur une ligne.
  const line = firstMessage.replace(/\s+/g, ' ').trim();
  const title = line.length > TITLE_MAX ? `${line.slice(0, TITLE_MAX - 1)}…` : line;
  const at = now();
  const { lastInsertRowid } = db()
    .prepare('INSERT INTO conversations (agent_id, title, about_run_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
    .run(agentId, title || 'Conversation', aboutRunId ?? null, at, at);
  return getConversation(Number(lastInsertRowid))!;
}

export function getConversation(id: number): Conversation | undefined {
  return db().prepare(`SELECT ${COLUMNS} FROM conversations WHERE id = ?`).get(id) as unknown as Conversation | undefined;
}

export function listConversations(limit = 100): Conversation[] {
  return db().prepare(`SELECT ${COLUMNS} FROM conversations ORDER BY updated_at DESC LIMIT ?`).all(limit) as unknown as Conversation[];
}

export function deleteConversation(id: number): void {
  // Les exécutions restent dans l'Historique (conversation_id passe à NULL).
  const { changes } = db().prepare('DELETE FROM conversations WHERE id = ?').run(id);
  if (!changes) throw new Error(`Conversation n°${id} introuvable`);
}

/** Longueur maximale d'un titre, celle du titre automatique. */
export const TITLE_MAX = 70;

/** Change le titre (sans toucher à `updated_at` : renommer ne remonte pas la conversation dans la liste). */
export function renameConversation(id: number, title: string): Conversation {
  const { changes } = db().prepare('UPDATE conversations SET title = ? WHERE id = ?').run(title, id);
  if (!changes) throw new Error(`Conversation n°${id} introuvable`);
  return getConversation(id)!;
}

export function touchConversation(id: number): void {
  db().prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(now(), id);
}

/** Le rapport dont parle une conversation : la tâche et le résultat de l'exécution, s'il y en a un. */
export function aboutRun(runId: number | null): ConversationAbout | null {
  if (runId === null) return null;
  const run = db().prepare('SELECT id, agent_id, task, result, started_at FROM runs WHERE id = ?').get(runId) as
    | { id: number; agent_id: string; task: string; result: string | null; started_at: string }
    | undefined;
  if (!run?.result) return null;
  return {
    runId: run.id,
    agentId: run.agent_id,
    agentName: getAgent(run.agent_id)?.def?.name ?? run.agent_id,
    task: run.task,
    report: run.result,
    startedAt: run.started_at,
  };
}

/** Ce que le harnais voit de la conversation : l'historique, et de quoi le remplacer à la fin d'une réponse. */
export function conversationFor(id: number): ConversationApi {
  const row = db().prepare('SELECT history, about_run_id FROM conversations WHERE id = ?').get(id) as
    | { history: string; about_run_id: number | null }
    | undefined;
  if (!row) throw new Error(`Conversation n°${id} introuvable`);
  return {
    id,
    history: parseJson<BetaMessageParam[]>(row.history) ?? [],
    about: aboutRun(row.about_run_id),
    save(messages) {
      db().prepare('UPDATE conversations SET history = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(messages), now(), id);
    },
  };
}
