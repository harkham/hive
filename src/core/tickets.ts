// Les tickets d'un projet (section Développement) : ce que Claude Code doit faire, dans un tableau à cinq colonnes.
// Toi, tu crées, ordonnes, déplaces et réponds ; Hive passe un ticket « En cours » quand Claude Code le prend, puis le
// range d'après ce qu'il observe (src/harnais/claude-code). « En cours » n'appartient qu'à Hive : tu ne peux ni y mettre
// un ticket, ni en sortir un qu'une exécution travaille.
import { db, now } from './db.ts';

export const STATUTS = ['a_faire', 'en_cours', 'bloque', 'a_valider', 'fini'] as const;
export type Statut = (typeof STATUTS)[number];

export interface Ticket {
  id: number;
  agent_id: string;
  titre: string;
  description: string;
  statut: Statut;
  position: number;
  question: string | null;
  bilan: string | null;
  branche: string | null;
  pr_url: string | null;
  pr_numero: number | null;
  run_id: number | null;
  /** Le résultat de la vérification du projet, au dernier passage (JSON, voir src/core/verification.ts). */
  verification: string | null;
  created_at: string;
  updated_at: string;
}

const erreur = (message: string, statusCode = 400) => Object.assign(new Error(message), { statusCode });

export function getTicket(id: number): Ticket | undefined {
  return db().prepare('SELECT * FROM dev_tickets WHERE id = ?').get(id) as unknown as Ticket | undefined;
}

function ticketOu404(id: number): Ticket {
  const ticket = getTicket(id);
  if (!ticket) throw erreur(`Ticket n°${id} introuvable`, 404);
  return ticket;
}

export function listTickets(agentId: string): Ticket[] {
  return db().prepare('SELECT * FROM dev_tickets WHERE agent_id = ? ORDER BY position, id').all(agentId) as unknown as Ticket[];
}

export function compterTickets(agentId: string): Record<Statut, number> {
  const compte = Object.fromEntries(STATUTS.map((s) => [s, 0])) as Record<Statut, number>;
  for (const row of db().prepare('SELECT statut, COUNT(*) AS n FROM dev_tickets WHERE agent_id = ? GROUP BY statut').all(agentId) as Array<{ statut: Statut; n: number }>) {
    compte[row.statut] = row.n;
  }
  return compte;
}

/** La position pour mettre un ticket au début ou à la fin d'une colonne. */
function positionDans(agentId: string, statut: Statut, ou: 'debut' | 'fin'): number {
  const row = db()
    .prepare(`SELECT ${ou === 'debut' ? 'MIN' : 'MAX'}(position) AS p FROM dev_tickets WHERE agent_id = ? AND statut = ?`)
    .get(agentId, statut) as { p: number | null };
  return row.p === null ? 1 : ou === 'debut' ? row.p - 1 : row.p + 1;
}

export function creerTicket(agentId: string, input: { titre: string; description?: string }): Ticket {
  const at = now();
  const { lastInsertRowid } = db()
    .prepare('INSERT INTO dev_tickets (agent_id, titre, description, statut, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(agentId, input.titre.trim(), (input.description ?? '').trim(), 'a_faire', positionDans(agentId, 'a_faire', 'fin'), at, at);
  return getTicket(Number(lastInsertRowid))!;
}

export function modifierTicket(id: number, patch: { titre?: string; description?: string }): Ticket {
  const ticket = ticketOu404(id);
  db()
    .prepare('UPDATE dev_tickets SET titre = ?, description = ?, updated_at = ? WHERE id = ?')
    .run((patch.titre ?? ticket.titre).trim(), (patch.description ?? ticket.description).trim(), now(), id);
  return getTicket(id)!;
}

/** Déplacer un ticket dans une autre colonne (au début ou à la fin). « En cours » est réservé à Hive. */
export function deplacerTicket(id: number, statut: Statut, ou: 'debut' | 'fin' = 'fin'): Ticket {
  const ticket = ticketOu404(id);
  if (statut === 'en_cours') throw erreur('« En cours », c’est Hive qui y met un ticket, quand Claude Code le prend.');
  if (ticket.statut === 'en_cours') throw erreur('Claude Code travaille sur ce ticket : attends la fin, ou arrête l’exécution.', 409);
  db()
    .prepare('UPDATE dev_tickets SET statut = ?, position = ?, question = CASE WHEN ? = \'bloque\' THEN question ELSE NULL END, updated_at = ? WHERE id = ?')
    .run(statut, positionDans(ticket.agent_id, statut, ou), statut, now(), id);
  return getTicket(id)!;
}

/** Monter ou descendre un ticket dans sa colonne (l'ordre de traitement, pour « À faire »). */
export function ordonnerTicket(id: number, sens: 'haut' | 'bas'): Ticket {
  const ticket = ticketOu404(id);
  const voisin = db()
    .prepare(
      `SELECT id, position FROM dev_tickets WHERE agent_id = ? AND statut = ? AND position ${sens === 'haut' ? '<' : '>'} ? ORDER BY position ${sens === 'haut' ? 'DESC' : 'ASC'} LIMIT 1`,
    )
    .get(ticket.agent_id, ticket.statut, ticket.position) as { id: number; position: number } | undefined;
  if (!voisin) return ticket;
  const d = db();
  d.exec('BEGIN');
  try {
    d.prepare('UPDATE dev_tickets SET position = ?, updated_at = ? WHERE id = ?').run(voisin.position, now(), ticket.id);
    d.prepare('UPDATE dev_tickets SET position = ?, updated_at = ? WHERE id = ?').run(ticket.position, now(), voisin.id);
    d.exec('COMMIT');
  } catch (error) {
    d.exec('ROLLBACK');
    throw error;
  }
  return getTicket(id)!;
}

export function supprimerTicket(id: number): void {
  const ticket = ticketOu404(id);
  if (ticket.statut === 'en_cours') throw erreur('Claude Code travaille sur ce ticket : attends la fin, ou arrête l’exécution.', 409);
  db().prepare('DELETE FROM dev_tickets WHERE id = ?').run(id);
}

/**
 * Ta réponse à la question d'un ticket bloqué : elle s'ajoute à sa description (Claude Code la lira au prochain
 * passage), et le ticket revient en tête de « À faire ».
 */
export function repondreTicket(id: number, reponse: string): Ticket {
  const ticket = ticketOu404(id);
  if (ticket.statut !== 'bloque') throw erreur('Ce ticket n’attend pas de réponse.');
  const echange = `**Question de Claude Code** : ${ticket.question ?? '(sans question)'}\n**Réponse** : ${reponse.trim()}`;
  const description = ticket.description ? `${ticket.description}\n\n${echange}` : echange;
  db()
    .prepare("UPDATE dev_tickets SET description = ?, question = NULL, statut = 'a_faire', position = ?, updated_at = ? WHERE id = ?")
    .run(description, positionDans(ticket.agent_id, 'a_faire', 'debut'), now(), id);
  return getTicket(id)!;
}

/**
 * Les tickets restés « En cours » sans exécution qui les travaille (Hive a redémarré, l'exécution a été coupée) :
 * remis en tête de « À faire », avec un mot.
 */
export function recupererTickets(agentId: string, enCours: (runId: number) => boolean): void {
  const orphelins = db()
    .prepare("SELECT id, run_id FROM dev_tickets WHERE agent_id = ? AND statut = 'en_cours'")
    .all(agentId) as Array<{ id: number; run_id: number | null }>;
  for (const t of orphelins) {
    if (t.run_id !== null && enCours(t.run_id)) continue;
    db()
      .prepare("UPDATE dev_tickets SET statut = 'a_faire', position = ?, bilan = ?, updated_at = ? WHERE id = ? AND statut = 'en_cours'")
      .run(positionDans(agentId, 'a_faire', 'debut'), 'Interrompu avant la fin (Hive a redémarré, ou l’exécution a été coupée) : remis à faire.', now(), t.id);
  }
}

// ---- Pour le traitement par Claude Code (harnais/claude-code)

/** Ajoute un paragraphe au bilan d'un ticket déjà rangé : le déploiement, qui suit sa fusion. */
export function completerBilan(id: number, texte: string): void {
  const ticket = getTicket(id);
  if (!ticket) return;
  db().prepare('UPDATE dev_tickets SET bilan = ?, updated_at = ? WHERE id = ?').run(ticket.bilan ? `${ticket.bilan}\n\n${texte}` : texte, now(), id);
}

/** Le prochain ticket « À faire », dans l'ordre de la colonne. */
export function prochainTicket(agentId: string): Ticket | undefined {
  return db().prepare("SELECT * FROM dev_tickets WHERE agent_id = ? AND statut = 'a_faire' ORDER BY position, id LIMIT 1").get(agentId) as unknown as
    | Ticket
    | undefined;
}

/** Claude Code prend le ticket : seulement s'il est toujours « À faire » (tu as pu le déplacer entre-temps). */
export function prendreTicket(id: number, runId: number): boolean {
  const { changes } = db()
    .prepare("UPDATE dev_tickets SET statut = 'en_cours', run_id = ?, question = NULL, updated_at = ? WHERE id = ? AND statut = 'a_faire'")
    .run(runId, now(), id);
  return Number(changes) === 1;
}

/**
 * Range le ticket à la fin du passage, d'après ce que Hive a observé : seulement s'il est toujours « En cours » pour
 * cette exécution (tu as pu le supprimer). Remis « À faire » (arrêt, seuil), il repart en tête de la colonne.
 */
export function finirTicket(
  id: number,
  runId: number,
  fin: {
    statut: Exclude<Statut, 'en_cours'>;
    question?: string | null;
    bilan?: string | null;
    branche?: string | null;
    pr_url?: string | null;
    pr_numero?: number | null;
    verification?: string | null;
  },
): boolean {
  const ticket = getTicket(id);
  if (!ticket || ticket.statut !== 'en_cours' || ticket.run_id !== runId) return false;
  const { changes } = db()
    .prepare(
      `UPDATE dev_tickets SET statut = ?, position = ?, question = ?, bilan = COALESCE(?, bilan), branche = COALESCE(?, branche),
         pr_url = COALESCE(?, pr_url), pr_numero = COALESCE(?, pr_numero), verification = ?, updated_at = ?
       WHERE id = ? AND statut = 'en_cours' AND run_id = ?`,
    )
    .run(
      fin.statut,
      positionDans(ticket.agent_id, fin.statut, fin.statut === 'a_faire' ? 'debut' : 'fin'),
      fin.question ?? null,
      fin.bilan ?? null,
      fin.branche ?? null,
      fin.pr_url ?? null,
      fin.pr_numero ?? null,
      fin.verification ?? null,
      now(),
      id,
      runId,
    );
  return Number(changes) === 1;
}

/** Les tickets « À valider » dont la pull request a été fusionnée passent « Fini ». Renvoie leur nombre. */
export function ticketsFusionnes(agentId: string, fusionnees: number[]): number {
  if (!fusionnees.length) return 0;
  let n = 0;
  for (const ticket of listTickets(agentId).filter((t) => t.statut === 'a_valider' && t.pr_numero !== null && fusionnees.includes(t.pr_numero))) {
    const { changes } = db()
      .prepare("UPDATE dev_tickets SET statut = 'fini', position = ?, updated_at = ? WHERE id = ? AND statut = 'a_valider'")
      .run(positionDans(agentId, 'fini', 'fin'), now(), ticket.id);
    n += Number(changes);
  }
  return n;
}

/**
 * Une branche publiée après coup (« Publier » sur la page du projet) : son ticket reçoit la pull request, et passe
 * « À valider » s'il était « Bloqué » (sur une publication ratée). Renvoie le ticket, s'il y en a un.
 */
export function relierPublication(agentId: string, branche: string, pr: { number: number; url: string }): Ticket | undefined {
  // Par sa branche, ou par le numéro écrit dans son nom (hive/ticket-<n>-r<exécution>) : une exécution interrompue
  // n'a pas eu le temps de la noter sur le ticket.
  const numero = Number(branche.match(/^hive\/ticket-(\d+)-r\d+$/)?.[1] ?? 0);
  const ticket = db()
    .prepare("SELECT * FROM dev_tickets WHERE agent_id = ? AND (branche = ? OR id = ?) AND statut != 'en_cours' ORDER BY branche = ? DESC LIMIT 1")
    .get(agentId, branche, numero, branche) as unknown as Ticket | undefined;
  if (!ticket) return undefined;
  // Bloqué sur une publication ratée, ou remis à faire après un arrêt : son travail publié attend ta relecture.
  const debloque = ticket.statut === 'bloque' || ticket.statut === 'a_faire';
  db()
    .prepare('UPDATE dev_tickets SET pr_url = ?, pr_numero = ?, branche = ?, statut = ?, question = ?, position = ?, updated_at = ? WHERE id = ?')
    .run(pr.url, pr.number, branche, debloque ? 'a_valider' : ticket.statut, debloque ? null : ticket.question, debloque ? positionDans(agentId, 'a_valider', 'fin') : ticket.position, now(), ticket.id);
  return getTicket(ticket.id);
}
