// Le carnet : notes libres que tu écris dans l'interface et que les agents lisent (et complètent).
// Visibilité : « global » (tous les agents, y compris ceux créés plus tard) ou « agents » (seulement ceux choisis,
// table note_agents). Un agent ne reçoit jamais une note qui ne lui est pas destinée.
// Épinglée : l'agent la reçoit en entier dans son prompt. Les autres n'y figurent que par leur titre.
import { db, now } from './db.ts';
import { stateFor } from './state.ts';
import type { Note, NotesApi } from './types.ts';

// Ce que le prompt d'un agent peut contenir au plus : les notes épinglées en entier jusqu'à ~20 000 caractères
// (environ 5 000 tokens), puis les titres des autres. Une note épinglée qui ne tient plus passe dans les titres.
const PINNED_BUDGET = 20_000;
const MAX_TITLES = 100;

type Row = Omit<Note, 'pinned' | 'agents'> & { pinned: number };

/** Complète les lignes de la table notes : booléen pour pinned (SQLite range 0/1) et liste des agents. */
function toNotes(rows: unknown[]): Note[] {
  const list = rows as Row[];
  const ids = list.filter((r) => r.scope === 'agents').map((r) => r.id);
  const agents = new Map<number, string[]>();
  if (ids.length > 0) {
    const links = db()
      .prepare(`SELECT note_id, agent_id FROM note_agents WHERE note_id IN (${ids.map(() => '?').join(',')}) ORDER BY agent_id`)
      .all(...ids) as Array<{ note_id: number; agent_id: string }>;
    for (const { note_id, agent_id } of links) agents.set(note_id, [...(agents.get(note_id) ?? []), agent_id]);
  }
  return list.map((r) => ({ ...r, pinned: r.pinned === 1, agents: agents.get(r.id) ?? [] }));
}

const badRequest = (message: string) => Object.assign(new Error(message), { statusCode: 400 });

/** Vérifie et range la visibilité d'une note (à appeler dans une transaction). */
function setVisibility(id: number, scope: Note['scope'], agents: string[]): void {
  const unique = [...new Set(agents)];
  if (scope === 'agents' && unique.length === 0) throw badRequest('Choisis au moins un agent qui lira cette note.');
  db().prepare('UPDATE notes SET scope = ? WHERE id = ?').run(scope, id);
  db().prepare('DELETE FROM note_agents WHERE note_id = ?').run(id);
  if (scope === 'agents') {
    const insert = db().prepare('INSERT INTO note_agents (note_id, agent_id) VALUES (?, ?)');
    for (const agent of unique) insert.run(id, agent);
  }
}

function transaction<T>(work: () => T): T {
  db().exec('BEGIN');
  try {
    const result = work();
    db().exec('COMMIT');
    return result;
  } catch (error) {
    db().exec('ROLLBACK');
    throw error;
  }
}

/** Toutes les notes, ou celles qu'un agent donné lit (globales + celles qui lui sont destinées). */
export function listNotes(agentId?: string): Note[] {
  if (agentId) return notesFor(agentId).list();
  return toNotes(db().prepare('SELECT * FROM notes ORDER BY updated_at DESC').all());
}

export function getNote(id: number): Note | undefined {
  const row = db().prepare('SELECT * FROM notes WHERE id = ?').get(id);
  return row ? toNotes([row])[0] : undefined;
}

export interface NoteInput {
  title: string;
  content: string;
  author: string;
  scope: Note['scope'];
  agents?: string[];
  pinned?: boolean;
}

export function createNote(input: NoteInput): Note {
  const id = transaction(() => {
    const at = now();
    const { lastInsertRowid } = db()
      .prepare('INSERT INTO notes (scope, title, content, author, pinned, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(input.scope, input.title, input.content, input.author, input.pinned ? 1 : 0, at, at);
    const id = Number(lastInsertRowid);
    setVisibility(id, input.scope, input.agents ?? []);
    return id;
  });
  return getNote(id)!;
}

export function updateNote(
  id: number,
  patch: { title?: string; content?: string; scope?: Note['scope']; agents?: string[]; pinned?: boolean },
): Note {
  const note = getNote(id);
  if (!note) throw new Error(`Note n°${id} introuvable`);
  transaction(() => {
    db()
      .prepare('UPDATE notes SET title = ?, content = ?, pinned = ?, updated_at = ? WHERE id = ?')
      .run(patch.title ?? note.title, patch.content ?? note.content, (patch.pinned ?? note.pinned) ? 1 : 0, now(), id);
    if (patch.scope !== undefined || patch.agents !== undefined) {
      setVisibility(id, patch.scope ?? note.scope, patch.agents ?? note.agents);
    }
  });
  return getNote(id)!;
}

/**
 * Adopter une note écrite par un agent : elle devient la tienne, épinglée. Les agents qui la lisent l'appliquent alors
 * comme une de tes règles (elle est en entier dans leur prompt).
 */
export function adoptNote(id: number): Note {
  const note = getNote(id);
  if (!note) throw new Error(`Note n°${id} introuvable`);
  db().prepare("UPDATE notes SET author = 'moi', pinned = 1, updated_at = ? WHERE id = ?").run(now(), id);
  return getNote(id)!;
}

export function deleteNote(id: number): void {
  const { changes } = db().prepare('DELETE FROM notes WHERE id = ?').run(id);
  if (!changes) throw new Error(`Note n°${id} introuvable`);
}

/**
 * Ton retour sur une exécution (« Bien », « À corriger ») ou ton motif de refus d'une demande (« Refusé (mail_envoyer) ») :
 * une ligne ajoutée à la note de retours de l'agent, épinglée et lue par lui seul, qu'il relit donc en entier à chaque
 * exécution. Tu la lis, la réécris ou la condenses dans le carnet comme les autres. Son numéro est gardé dans l'état de
 * l'agent, pour la retrouver même renommée ; supprimée, le retour suivant en recrée une.
 */
export function ajouterRetour(input: { agentId: string; agentName: string; runId: number | null; quoi: string; texte: string }): Note {
  const state = stateFor(input.agentId);
  // Une ligne par retour : un texte sur plusieurs lignes est remis sur la sienne.
  const origine = input.runId === null ? '' : ` · exécution ${input.runId}`;
  const line = `- ${now().slice(0, 10)}${origine} · ${input.quoi} : ${input.texte.trim().replace(/\s+/g, ' ')}`;
  const existing = getNote(state.get<number>('retours_note') ?? 0);
  if (existing) return updateNote(existing.id, { content: `${existing.content.trimEnd()}\n${line}` });
  const note = createNote({
    title: `Retours pour ${input.agentName}`,
    content: `Ce que je t’ai dit de tes exécutions passées : tiens-en compte à chaque fois, sauf si ta tâche dit le contraire.\n\n${line}`,
    author: 'moi',
    scope: 'agents',
    agents: [input.agentId],
    pinned: true,
  });
  state.set('retours_note', note.id);
  return note;
}

// Les notes qu'un agent lit : les globales, et celles où il figure dans note_agents.
const VISIBLE_TO = "(scope = 'global' OR EXISTS (SELECT 1 FROM note_agents a WHERE a.note_id = notes.id AND a.agent_id = ?))";

/** La vue du carnet qu'a un agent donné : notes globales + celles qui lui sont destinées, rien d'autre. */
export function notesFor(agentId: string): NotesApi {
  const visible = (note: Note | undefined): note is Note =>
    !!note && (note.scope === 'global' || note.agents.includes(agentId));
  const getVisible = (id: number): Note => {
    const note = getNote(id);
    if (!visible(note)) throw new Error(`Note n°${id} introuvable`);
    return note;
  };

  const list = (): Note[] =>
    toNotes(db().prepare(`SELECT * FROM notes WHERE ${VISIBLE_TO} ORDER BY scope = 'global' DESC, updated_at DESC`).all(agentId));

  // Comment l'agent voit la portée d'une note.
  const where = (note: Note): string => {
    if (note.scope === 'global') return 'tous les agents';
    const others = note.agents.filter((a) => a !== agentId);
    return others.length === 0 ? 'toi seul' : `toi et ${others.join(', ')}`;
  };

  return {
    list,
    search(query) {
      const like = `%${query.toLowerCase()}%`;
      return toNotes(
        db()
          .prepare(`SELECT * FROM notes WHERE ${VISIBLE_TO} AND (lower(title) LIKE ? OR lower(content) LIKE ?) ORDER BY updated_at DESC LIMIT 20`)
          .all(agentId, like, like),
      );
    },
    get: (id) => {
      const note = getNote(id);
      return visible(note) ? note : undefined;
    },
    // Un agent écrit pour lui seul ou pour tous : choisir d'autres agents reste ta décision.
    // Une note écrite par un agent n'est pas épinglée : c'est toi qui décides de ce qui entre en entier dans les prompts.
    create: ({ title, content, scope = 'agent' }) =>
      createNote({
        title,
        content,
        author: agentId,
        pinned: false,
        ...(scope === 'global' ? { scope: 'global' } : { scope: 'agents', agents: [agentId] }),
      }),
    update: (id, patch) => {
      getVisible(id);
      return updateNote(id, { title: patch.title, content: patch.content });
    },
    remove: (id) => {
      getVisible(id);
      deleteNote(id);
    },
    where,
    forPrompt() {
      const notes = list();
      if (notes.length === 0) return '<carnet>\n(vide)\n</carnet>';

      // Les épinglées en entier (tes règles et préférences doivent s'appliquer à chaque fois), dans la limite du budget.
      let budget = PINNED_BUDGET;
      const full: string[] = [];
      const titlesOnly: Note[] = [];
      for (const note of notes) {
        const block = note.pinned ? noteBlock(note, where(note)) : '';
        if (note.pinned && block.length <= budget) {
          full.push(block);
          budget -= block.length;
        } else {
          titlesOnly.push(note);
        }
      }

      // Les autres par leur titre : l'agent ouvre celles qui servent à sa tâche. Le prompt reste petit quand le carnet grossit.
      const parts = ['<carnet>'];
      if (full.length > 0) parts.push('Notes épinglées (en entier) :', ...full);
      if (titlesOnly.length > 0) {
        parts.push('Autres notes (titre seulement : lis avec carnet_lire celles qui concernent ta tâche) :');
        parts.push(...titlesOnly.slice(0, MAX_TITLES).map((note) => titleLine(note, where(note))));
        if (titlesOnly.length > MAX_TITLES) {
          parts.push(`(… et ${titlesOnly.length - MAX_TITLES} notes plus anciennes : cherche-les avec carnet_chercher)`);
        }
      }
      parts.push('</carnet>');
      return parts.join('\n');
    },
  };
}

const byWhom = (note: Note): string => (note.author === 'moi' ? "par l'utilisateur" : `par l'agent ${note.author}`);

const noteBlock = (note: Note, where: string): string =>
  `<note id="${note.id}" titre="${escapeAttr(note.title)}" lue-par="${where}" ecrite="${byWhom(note)}" maj="${note.updated_at.slice(0, 10)}">\n${note.content}\n</note>`;

const titleLine = (note: Note, where: string): string =>
  `- n°${note.id} « ${note.title} » (lue par ${where}, ${byWhom(note)}, maj ${note.updated_at.slice(0, 10)}${note.pinned ? ', épinglée mais trop longue pour être affichée' : ''})`;

const escapeAttr = (text: string): string => text.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
