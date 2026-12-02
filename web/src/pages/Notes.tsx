// Le carnet : ta mémoire libre. Chaque note est lue par tous les agents ou seulement par ceux que tu choisis.
// Les agents lisent en entier les notes épinglées, et seulement le titre des autres.
import { useMemo, useState } from 'react';
import { api, type Note, type NoteInput } from '../api';
import { ago, dateTime, EmptyState, ErrorBox, Icon, useData } from '../lib';
import { CarnetTabs } from './SharedFiles';

// author : 'moi' ou l'agent qui l'a écrite (absent pour une nouvelle note).
type Draft = NoteInput & { id?: number; author?: string };
// Une nouvelle note est épinglée et lue par tous : ce que tu écris est en général une règle ou une préférence.
const EMPTY: Draft = { title: '', content: '', scope: 'global', agents: [], pinned: true };

// Même limite que src/core/notes.ts : au-delà, les épinglées les plus anciennes ne sont montrées que par leur titre.
const PINNED_BUDGET = 20_000;
// Ordre de grandeur pour du français : environ 3,5 caractères par token.
const approxTokens = (chars: number) => Math.ceil(chars / 3.5).toLocaleString('fr-FR');

const readBy = (note: Note, agentId: string) => note.scope === 'global' || note.agents.includes(agentId);
const plural = (n: number, word: string) => `${n} ${word}${n > 1 ? 's' : ''}`;

export function NotesPage() {
  const { data: notes, error, reload } = useData(api.notes, []);
  const { data: agents } = useData(api.agents, []);
  // 'toutes', 'epinglees', 'global', 'par-moi', 'par-agents' ou 'agent:<id>' (ce que lit cet agent)
  const [filter, setFilter] = useState('toutes');
  const [query, setQuery] = useState('');
  const [draft, setDraft] = useState<Draft>();
  const [saveError, setSaveError] = useState<string>();

  const names = useMemo(() => new Map((agents ?? []).map((a) => [a.id, a.name])), [agents]);
  const agentName = (id: string) => names.get(id) ?? `${id} (introuvable)`;
  const filterAgent = filter.startsWith('agent:') ? filter.slice('agent:'.length) : undefined;

  const visible = useMemo(
    () =>
      (notes ?? []).filter(
        (n) =>
          (filter === 'toutes' ||
            (filter === 'epinglees' && n.pinned) ||
            (filter === 'global' && n.scope === 'global') ||
            (filter === 'par-moi' && n.author === 'moi') ||
            (filter === 'par-agents' && n.author !== 'moi') ||
            (filterAgent !== undefined && readBy(n, filterAgent))) &&
          (!query || `${n.title}\n${n.content}`.toLowerCase().includes(query.toLowerCase())),
      ),
    [notes, filter, filterAgent, query],
  );

  // Ce que pèsent les épinglées : pour un agent quand le filtre en désigne un, sinon pour tout le carnet.
  const base = filterAgent ? (notes ?? []).filter((n) => readBy(n, filterAgent)) : (notes ?? []);
  const pinned = base.filter((n) => n.pinned);
  const pinnedChars = pinned.reduce((sum, n) => sum + n.title.length + n.content.length, 0);
  const others = base.length - pinned.length;

  // Les agents qu'on peut cocher : ceux qui existent, plus ceux d'une note dont l'agent a été supprimé depuis.
  const choices = [...new Set([...(agents ?? []).map((a) => a.id), ...(draft?.agents ?? [])])];
  const missingAgents = draft?.scope === 'agents' && draft.agents.length === 0;

  async function save() {
    if (!draft) return;
    try {
      const body: NoteInput = {
        title: draft.title,
        content: draft.content,
        scope: draft.scope,
        agents: draft.scope === 'agents' ? draft.agents : [],
        pinned: draft.pinned,
      };
      const saved = draft.id ? await api.updateNote(draft.id, body) : await api.createNote(body);
      setDraft(toDraft(saved));
      setSaveError(undefined);
      await reload();
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : String(e));
    }
  }

  async function adopt() {
    if (!draft?.id) return;
    try {
      setDraft(toDraft(await api.adoptNote(draft.id)));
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

  function toggleAgent(id: string, on: boolean) {
    if (!draft) return;
    setDraft({ ...draft, agents: on ? [...draft.agents, id] : draft.agents.filter((a) => a !== id) });
  }

  return (
    <>
      <header className="page-head hex-field">
        <div>
          <h1>Carnet</h1>
          <p className="lead">
            Ce que tes agents doivent savoir : tes règles, tes préférences, les infos pratiques. Les notes épinglées sont lues en entier à
            chaque exécution, les autres par leur titre.
          </p>
          {notes && notes.length > 0 && (
            <p className="carnet-budget">
              <Icon name="pin" size={15} />
              <span>
                {pinned.length === 0
                  ? filterAgent
                    ? `${agentName(filterAgent)} ne lit aucune note épinglée.`
                    : 'Aucune note épinglée : les agents ne voient que des titres.'
                  : `${filterAgent ? `${agentName(filterAgent)} lit ` : ''}${plural(pinned.length, 'épinglée')}, environ ${approxTokens(pinnedChars)} tokens relus à chaque exécution.`}
                {others > 0 && ` ${plural(others, 'autre')} par le titre seulement.`}
                {pinnedChars > PINNED_BUDGET && ' Au-delà de 20 000 caractères, les plus anciennes ne sont plus montrées que par leur titre.'}
              </span>
            </p>
          )}
        </div>
        <button className="primary" onClick={() => setDraft({ ...EMPTY })}>
          Nouvelle note
        </button>
      </header>
      <CarnetTabs current="notes" />
      <ErrorBox message={error} />

      {/* Sur téléphone, la note ouverte prend la place de la liste (classe editing). */}
      <div className={`split carnet${draft ? ' editing' : ''}`}>
        <div className="note-list">
          <div className="row note-toolbar">
            <input placeholder="Chercher…" value={query} onChange={(e) => setQuery(e.target.value)} />
            <select value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Filtrer les notes">
              <option value="toutes">Toutes</option>
              <option value="epinglees">Épinglées</option>
              <option value="global">Pour tous les agents</option>
              <option value="par-moi">Écrites par moi</option>
              <option value="par-agents">Écrites par les agents</option>
              {(agents ?? []).map((a) => (
                <option key={a.id} value={`agent:${a.id}`}>
                  Lues par {a.name}
                </option>
              ))}
            </select>
          </div>
          {/* Deux groupes : ce que les agents lisent en entier, puis ce qu'ils ne voient que par le titre. */}
          {[
            { key: 'epinglees', label: 'Épinglées', hint: 'lues en entier', notes: visible.filter((n) => n.pinned) },
            { key: 'autres', label: 'Autres', hint: 'lues par le titre', notes: visible.filter((n) => !n.pinned) },
          ]
            .filter((group) => group.notes.length > 0)
            .map((group) => (
              <section key={group.key} className="note-group">
                <h2>
                  {group.key === 'epinglees' && <Icon name="pin" size={14} />}
                  {group.label}
                  <span>
                    {group.notes.length}, {group.hint}
                  </span>
                </h2>
                <div className="note-rows">
                  {group.notes.map((note) => (
                    <button
                      key={note.id}
                      className={`note-row${note.author !== 'moi' ? ' by-agent' : ''}${draft?.id === note.id ? ' active' : ''}`}
                      onClick={() => {
                        setDraft(toDraft(note));
                        // Sur téléphone, la note prend la place de la liste : on la montre depuis le haut.
                        if (window.matchMedia('(max-width: 860px)').matches) window.scrollTo(0, 0);
                      }}
                    >
                      <span className="note-row-title">
                        {note.author !== 'moi' && (
                          <span className="note-row-agent" title={`Écrite par ${agentName(note.author)}`}>
                            <Icon name="agents" size={13} />
                          </span>
                        )}
                        {note.title}
                      </span>
                      <span className="note-row-when" title={dateTime(note.updated_at)}>
                        {ago(note.updated_at)}
                      </span>
                      <span className="note-row-excerpt">{note.content.replace(/\s+/g, ' ').slice(0, 160) || '(vide)'}</span>
                      <span className="note-row-readers" title="Les agents qui lisent cette note">
                        {note.scope === 'global' ? 'Tous les agents' : note.agents.map(agentName).join(', ')}
                      </span>
                    </button>
                  ))}
                </div>
              </section>
            ))}
          {notes && visible.length === 0 &&
            (notes.length === 0 ? (
              <EmptyState icon="notes" title="Le carnet est vide">
                Commence par ce que tout agent devrait savoir sur toi : ta ville, tes préférences, tes règles.
              </EmptyState>
            ) : (
              <EmptyState compact icon="search" title="Aucune note ne correspond">
                Essaie un autre mot, ou un autre filtre.
              </EmptyState>
            ))}
        </div>

        {draft ? (
          <div className="panel note-editor">
            <button className="ghost note-back" onClick={() => setDraft(undefined)}>
              <Icon name="back" size={16} />
              Toutes les notes
            </button>
            {draft.author && draft.author !== 'moi' && (
              <div className="note-origin">
                <span>
                  <Icon name="agents" size={15} />
                  Écrite par <strong>{agentName(draft.author)}</strong>. Adopte-la pour en faire une de tes règles : elle devient la tienne,
                  épinglée, et les agents qui la lisent l’appliquent.
                </span>
                <button onClick={adopt}>Adopter</button>
              </div>
            )}
            <input
              className="title-input"
              placeholder="Titre"
              value={draft.title}
              onChange={(e) => setDraft({ ...draft, title: e.target.value })}
            />
            <textarea
              rows={9}
              placeholder="Contenu (Markdown)"
              value={draft.content}
              onChange={(e) => setDraft({ ...draft, content: e.target.value })}
              onKeyDown={(e) => (e.metaKey || e.ctrlKey) && e.key === 's' && (e.preventDefault(), save())}
            />
            <div className="visibility" role="radiogroup" aria-label="Lue par">
              <span className="visibility-label">Lue par</span>
              <label className="check" title="Tous les agents, y compris ceux que tu créeras plus tard">
                <input type="radio" name="scope" checked={draft.scope === 'global'} onChange={() => setDraft({ ...draft, scope: 'global' })} />
                <span>Tous les agents</span>
              </label>
              <label className="check">
                <input type="radio" name="scope" checked={draft.scope === 'agents'} onChange={() => setDraft({ ...draft, scope: 'agents' })} />
                <span>Certains</span>
              </label>
              {draft.scope === 'agents' && (
                <div className="agent-picks">
                  {choices.map((id) => (
                    <label key={id} className="check">
                      <input type="checkbox" checked={draft.agents.includes(id)} onChange={(e) => toggleAgent(id, e.target.checked)} />
                      <span>{agentName(id)}</span>
                    </label>
                  ))}
                  {missingAgents && <small className="picks-warning">Coche au moins un agent.</small>}
                </div>
              )}
            </div>
            <label className="check pin-check">
              <input type="checkbox" checked={draft.pinned} onChange={(e) => setDraft({ ...draft, pinned: e.target.checked })} />
              <span>
                <strong>Épinglée</strong>{' '}
                <small>{draft.pinned ? ': lue en entier à chaque exécution' : ': non, seul le titre est vu (la note est ouverte si besoin)'}</small>
              </span>
            </label>
            <ErrorBox message={saveError} />
            <div className="row between">
              <button className="primary" onClick={save} disabled={!draft.title.trim() || missingAgents}>
                Enregistrer
              </button>
              {draft.id && (
                <button className="danger" onClick={remove}>
                  Supprimer
                </button>
              )}
            </div>
          </div>
        ) : null}
      </div>
    </>
  );
}

const toDraft = (note: Note): Draft => ({
  id: note.id,
  author: note.author,
  title: note.title,
  content: note.content,
  scope: note.scope,
  agents: note.agents,
  pinned: note.pinned,
});
