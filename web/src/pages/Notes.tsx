// Le carnet : ta mémoire libre, lue par les agents à chaque exécution.
import { useMemo, useState } from 'react';
import { api, type Note } from '../api';
import { ago, dateTime, ErrorBox, useData } from '../lib';

type Draft = { id?: number; title: string; content: string; scope: string };
const EMPTY: Draft = { title: '', content: '', scope: 'global' };

export function NotesPage() {
  const { data: notes, error, reload } = useData(api.notes, []);
  const { data: agents } = useData(api.agents, []);
  const [filter, setFilter] = useState('toutes');
  const [query, setQuery] = useState('');
  const [draft, setDraft] = useState<Draft>();
  const [saveError, setSaveError] = useState<string>();

  const visible = useMemo(
    () =>
      (notes ?? []).filter(
        (n) =>
          (filter === 'toutes' || n.scope === filter) &&
          (!query || `${n.title}\n${n.content}`.toLowerCase().includes(query.toLowerCase())),
      ),
    [notes, filter, query],
  );
  const scopes = ['global', ...(agents ?? []).map((a) => a.id)];
  const scopeLabel = (scope: string) => (scope === 'global' ? 'Tous les agents' : `Agent ${scope}`);

  async function save() {
    if (!draft) return;
    try {
      const body = { title: draft.title, content: draft.content, scope: draft.scope };
      const saved = draft.id ? await api.updateNote(draft.id, body) : await api.createNote(body);
      setDraft(toDraft(saved));
      setSaveError(undefined);
      await reload();
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : String(e));
    }
  }

  async function remove() {
    if (!draft?.id) return;
    await api.deleteNote(draft.id);
    setDraft(undefined);
    await reload();
  }

  return (
    <>
      <header className="page-head hex-field">
        <div>
          <h1>Carnet</h1>
          <p className="lead">
            Ce que tes agents doivent savoir : tes préférences, tes règles, les infos pratiques. Ils le relisent à chaque exécution et peuvent
            y ajouter ce qu’ils apprennent.
          </p>
        </div>
        <button className="primary" onClick={() => setDraft({ ...EMPTY })}>
          Nouvelle note
        </button>
      </header>
      <ErrorBox message={error} />

      <div className="split">
        <div className="note-list">
          <div className="row">
            <input placeholder="Chercher…" value={query} onChange={(e) => setQuery(e.target.value)} />
            <select value={filter} onChange={(e) => setFilter(e.target.value)}>
              <option value="toutes">Toutes</option>
              {scopes.map((s) => (
                <option key={s} value={s}>
                  {scopeLabel(s)}
                </option>
              ))}
            </select>
          </div>
          {visible.map((note) => (
            <button key={note.id} className={`note-item ${draft?.id === note.id ? 'active' : ''}`} onClick={() => setDraft(toDraft(note))}>
              <strong>{note.title}</strong>
              <span className="muted">{note.content.slice(0, 120) || '(vide)'}</span>
              <span className="note-meta">
                <span className="badge muted">{note.scope === 'global' ? 'Tous les agents' : note.scope}</span>
                {note.author !== 'moi' && <span className="badge claude">Écrite par {note.author}</span>}
                <span title={dateTime(note.updated_at)}>{ago(note.updated_at)}</span>
              </span>
            </button>
          ))}
          {notes && visible.length === 0 && (
            <p className="muted empty-line">{notes.length === 0 ? 'Le carnet est vide. Commence par ce que tout agent devrait savoir sur toi.' : 'Aucune note ne correspond.'}</p>
          )}
        </div>

        {draft ? (
          <div className="panel note-editor">
            <input
              className="title-input"
              placeholder="Titre"
              value={draft.title}
              onChange={(e) => setDraft({ ...draft, title: e.target.value })}
            />
            <textarea
              rows={14}
              placeholder="Contenu (Markdown)"
              value={draft.content}
              onChange={(e) => setDraft({ ...draft, content: e.target.value })}
              onKeyDown={(e) => (e.metaKey || e.ctrlKey) && e.key === 's' && (e.preventDefault(), save())}
            />
            <label className="field">
              <span>Visible par</span>
              <select value={draft.scope} onChange={(e) => setDraft({ ...draft, scope: e.target.value })}>
                {scopes.map((s) => (
                  <option key={s} value={s}>
                    {scopeLabel(s)}
                  </option>
                ))}
              </select>
            </label>
            <ErrorBox message={saveError} />
            <div className="row between">
              <button className="primary" onClick={save} disabled={!draft.title.trim()}>
                Enregistrer
              </button>
              {draft.id && (
                <button className="danger" onClick={remove}>
                  Supprimer
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="note-editor placeholder hex-field">
            <p>Choisis une note à gauche, ou crée-en une.</p>
          </div>
        )}
      </div>
    </>
  );
}

const toDraft = (note: Note): Draft => ({ id: note.id, title: note.title, content: note.content, scope: note.scope });
