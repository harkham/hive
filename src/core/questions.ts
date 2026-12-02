// Les questions qu'un agent te pose en cours d'exécution (outil demander) : la question part dans « À valider » avec
// une notification, et l'exécution attend ta réponse (4 heures au plus). L'attente vit en mémoire : un redémarrage la
// coupe, et les questions restées en suspens sont alors closes (une réponse n'aurait plus personne à qui parvenir).
import { db, now, parseJson } from './db.ts';
import { recordEvent } from './journal.ts';
import { notify } from './push.ts';
import { getAgent } from './registry.ts';

export interface Question {
  id: number;
  run_id: number;
  agent_id: string;
  /** Une question d'une étape « Demander » : l'exécution de scénario qui attend (run_id : l'étape d'avant). */
  scenario_run_id: number | null;
  /** Le nom de ce scénario (lu avec la question). */
  scenario_name: string | null;
  /** Pour une étape « Demander » : le résultat de l'étape qu'elle juge (run_id), à lire avant de répondre. */
  context: string | null;
  question: string;
  choices: string[];
  answer: string | null;
  status: 'en_attente' | 'repondue' | 'expiree' | 'annulee';
  created_at: string;
  answered_at: string | null;
}

let timeoutMs = 4 * 3600_000;
/** La durée d'attente d'une réponse (les tests la raccourcissent). */
export function setQuestionTimeout(ms: number): void {
  timeoutMs = ms;
}

/** Les exécutions qui attendent une réponse : question → de quoi la leur donner. */
const waiting = new Map<number, (answer: string) => void>();

const fromRow = (row: Record<string, unknown>): Question => ({ ...(row as unknown as Question), choices: parseJson<string[]>(row.choices) ?? [] });

function setStatus(id: number, status: Question['status'], answer: string | null = null): void {
  db().prepare('UPDATE questions SET status = ?, answer = ?, answered_at = ? WHERE id = ?').run(status, answer, now(), id);
}

/**
 * Pose la question et attend la réponse ; null si personne n'a répondu à temps. Une exécution arrêtée lève une erreur.
 * Pour une étape « Demander » d'un scénario : scenarioRunId, et le titre de la notification.
 */
export function askUser(input: {
  runId: number;
  agentId: string;
  question: string;
  choices: string[];
  signal: AbortSignal;
  scenarioRunId?: number;
  title?: string;
  /** Où mène la notification (« À valider » par défaut). */
  url?: string;
  /** Le texte de la notification (la question par défaut). */
  body?: string;
  /** Appelé dès que la question est posée, avec son numéro. */
  onAsked?: (id: number) => void;
}): Promise<string | null> {
  const { lastInsertRowid } = db()
    .prepare('INSERT INTO questions (run_id, agent_id, question, choices, status, created_at, scenario_run_id) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(input.runId, input.agentId, input.question, input.choices.length ? JSON.stringify(input.choices) : null, 'en_attente', now(), input.scenarioRunId ?? null);
  const id = Number(lastInsertRowid);
  recordEvent(input.runId, 'question', `Question n°${id} : ${input.question}`, { questionId: id, choices: input.choices });
  const name = getAgent(input.agentId)?.def?.name ?? input.agentId;
  notify('validation', { title: input.title ?? `${name} te pose une question`, body: input.body ?? input.question, url: input.url ?? '#/validations', tag: `question-${id}` });
  input.onAsked?.(id);

  return new Promise((resolve, reject) => {
    const finish = () => {
      waiting.delete(id);
      clearTimeout(timer);
      input.signal.removeEventListener('abort', onAbort);
    };
    const timer = setTimeout(() => {
      finish();
      setStatus(id, 'expiree');
      recordEvent(input.runId, 'question', `Question n°${id} : pas de réponse à temps`, { questionId: id });
      resolve(null);
    }, timeoutMs);
    const onAbort = () => {
      finish();
      setStatus(id, 'annulee');
      reject(new Error('Exécution arrêtée pendant qu’elle attendait une réponse.'));
    };
    input.signal.addEventListener('abort', onAbort, { once: true });
    waiting.set(id, (answer) => {
      finish();
      setStatus(id, 'repondue', answer);
      recordEvent(input.runId, 'question', `Question n°${id} : réponse reçue`, { questionId: id, answer });
      resolve(answer);
    });
  });
}

/** Ta réponse, transmise à l'exécution qui attend. Refusée si plus personne n'attend (terminée, arrêtée, redémarrage). */
export function answerQuestion(id: number, answer: string): Question {
  const give = waiting.get(id);
  const question = getQuestion(id);
  if (!question) throw Object.assign(new Error(`Question n°${id} introuvable`), { statusCode: 404 });
  if (!give) {
    if (question.status === 'en_attente') setStatus(id, 'expiree');
    throw Object.assign(new Error('Plus personne n’attend cette réponse : l’exécution est terminée, ou le serveur a redémarré.'), { statusCode: 409 });
  }
  give(answer);
  return getQuestion(id)!;
}

// Avec, pour une question d'une étape « Demander », le nom du scénario et le résultat jugé.
const SELECT = `SELECT q.*, sr.name AS scenario_name, CASE WHEN q.scenario_run_id IS NOT NULL THEN r.result END AS context
  FROM questions q LEFT JOIN scenario_runs sr ON sr.id = q.scenario_run_id LEFT JOIN runs r ON r.id = q.run_id`;

export function getQuestion(id: number): Question | undefined {
  const row = db().prepare(`${SELECT} WHERE q.id = ?`).get(id) as Record<string, unknown> | undefined;
  return row ? fromRow(row) : undefined;
}

export function listQuestions(status?: Question['status']): Question[] {
  const rows = (
    status
      ? db().prepare(`${SELECT} WHERE q.status = ? ORDER BY q.id DESC LIMIT 100`).all(status)
      : db().prepare(`${SELECT} ORDER BY q.id DESC LIMIT 100`).all()
  ) as Array<Record<string, unknown>>;
  return rows.map(fromRow);
}

/** Les questions posées par les étapes « Demander » d'une exécution de scénario. */
export function scenarioQuestions(scenarioRunId: number): Question[] {
  return (db().prepare(`${SELECT} WHERE q.scenario_run_id = ? ORDER BY q.id`).all(scenarioRunId) as Array<Record<string, unknown>>).map(fromRow);
}

export function countPendingQuestions(): number {
  return (db().prepare("SELECT count(*) AS n FROM questions WHERE status = 'en_attente'").get() as { n: number }).n;
}

/** Au démarrage : les questions restées en suspens n'ont plus personne qui attend (le redémarrage a coupé l'exécution). */
export function expireOrphanQuestions(): void {
  db().prepare("UPDATE questions SET status = 'expiree', answered_at = ? WHERE status = 'en_attente'").run(now());
}
