// Le carnet : notes libres que tu écris dans l'interface et que les agents lisent (et complètent).
// Portée « global » : visible par tous les agents. Portée = id d'un agent : visible par lui seul.
import { db, now } from './db.ts';
import type { Note, NotesApi } from './types.ts';

export function listNotes(scope?: string): Note[] {
  if (scope) return db().prepare('SELECT * FROM notes WHERE scope = ? ORDER BY updated_at DESC').all(scope) as unknown as Note[];
  return db().prepare('SELECT * FROM notes ORDER BY updated_at DESC').all() as unknown as Note[];
}

export function getNote(id: number): Note | undefined {
  return db().prepare('SELECT * FROM notes WHERE id = ?').get(id) as unknown as Note | undefined;
}

export function createNote(input: { scope: string; title: string; content: string; author: string }): Note {
  const at = now();
  const { lastInsertRowid } = db()
    .prepare('INSERT INTO notes (scope, title, content, author, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(input.scope, input.title, input.content, input.author, at, at);
  return getNote(Number(lastInsertRowid))!;
}

export function updateNote(id: number, patch: { title?: string; content?: string; scope?: string }): Note {
  const note = getNote(id);
  if (!note) throw new Error(`Note n°${id} introuvable`);
  db()
    .prepare('UPDATE notes SET title = ?, content = ?, scope = ?, updated_at = ? WHERE id = ?')
    .run(patch.title ?? note.title, patch.content ?? note.content, patch.scope ?? note.scope, now(), id);
  return getNote(id)!;
}

export function deleteNote(id: number): void {
  const { changes } = db().prepare('DELETE FROM notes WHERE id = ?').run(id);
  if (!changes) throw new Error(`Note n°${id} introuvable`);
}

/** La vue du carnet qu'a un agent donné : notes globales + les siennes, sans accès à celles des autres agents. */
export function notesFor(agentId: string): NotesApi {
  const visible = (note: Note | undefined): note is Note => !!note && (note.scope === 'global' || note.scope === agentId);
  const getVisible = (id: number): Note => {
    const note = getNote(id);
    if (!visible(note)) throw new Error(`Note n°${id} introuvable`);
    return note;
  };

  const list = (): Note[] =>
    db()
      .prepare("SELECT * FROM notes WHERE scope IN ('global', ?) ORDER BY scope = 'global' DESC, updated_at DESC")
      .all(agentId) as unknown as Note[];

  return {
    list,
    search(query) {
      const like = `%${query.toLowerCase()}%`;
      return db()
        .prepare(
          "SELECT * FROM notes WHERE scope IN ('global', ?) AND (lower(title) LIKE ? OR lower(content) LIKE ?) ORDER BY updated_at DESC LIMIT 20",
        )
        .all(agentId, like, like) as unknown as Note[];
    },
    get: (id) => {
      const note = getNote(id);
      return visible(note) ? note : undefined;
    },
    create: ({ title, content, scope = 'agent' }) =>
      createNote({ title, content, scope: scope === 'global' ? 'global' : agentId, author: agentId }),
    update: (id, patch) => {
      getVisible(id);
      return updateNote(id, patch);
    },
    remove: (id) => {
      getVisible(id);
      deleteNote(id);
    },
    forPrompt() {
      const notes = list();
      if (notes.length === 0) return '<carnet>\n(vide)\n</carnet>';
      // Au-delà de ~30 000 caractères on coupe : l'agent peut toujours chercher dans le carnet avec ses outils.
      let budget = 30_000;
      const parts: string[] = [];
      for (const note of notes) {
        const by = note.author === 'moi' ? "par l'utilisateur" : `par l'agent ${note.author}`;
        const where = note.scope === 'global' ? 'globale' : 'propre à cet agent';
        const block = `<note id="${note.id}" titre="${escapeAttr(note.title)}" portee="${where}" ecrite="${by}" maj="${note.updated_at.slice(0, 10)}">\n${note.content}\n</note>`;
        if (block.length > budget) {
          parts.push(`(… ${notes.length - parts.length} autres notes non affichées : utilise la recherche dans le carnet)`);
          break;
        }
        budget -= block.length;
        parts.push(block);
      }
      return `<carnet>\n${parts.join('\n')}\n</carnet>`;
    },
  };
}

const escapeAttr = (text: string): string => text.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
