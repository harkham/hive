// Outils → Serveurs : les serveurs joignables en SSH par les agents qui ont le paquet Serveurs. Hive crée la clé de
// chacun ; tu l'installes chez un utilisateur dédié du serveur, avec un accès limité ou complet (sudo sans mot de passe).
import { useState } from 'react';
import { toolsApi, type Serveur, type ServeurInput, type ServeursView } from '../api';
import { EmptyState, ErrorBox, Icon, useData, type RowState } from '../lib';

type SetView = (view: ServeursView) => void;

/** Une action avec son état : en cours, ou en erreur. */
function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  async function run<T>(action: () => Promise<T>): Promise<T | undefined> {
    setBusy(true);
    setError(undefined);
    try {
      return await action();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return undefined;
    } finally {
      setBusy(false);
    }
  }
  return { busy, run, feedback: <ErrorBox message={error} /> };
}

const VIDE: ServeurInput = { name: '', host: '', port: 22, username: '', mode: 'accord', acces: 'limite' };

/**
 * Sur le serveur, une fois : sudo sans mot de passe pour l'utilisateur, vérifié par visudo avant d'être installé (un
 * fichier temporaire à nom aléatoire, que personne d'autre ne peut remplacer entre la vérification et l'installation).
 * Le fichier installé n'a ni « . » ni « ~ » dans son nom : sudo l'ignorerait (comme fichierSudoers côté serveur).
 */
const commandeSudoers = (user: string) =>
  `f=$(mktemp) && echo '${user} ALL=(ALL) NOPASSWD: ALL' > "$f" && sudo visudo -cf "$f" && sudo install -m 440 -o root -g root "$f" /etc/sudoers.d/${user.replace(/[.~]/g, '_')} && rm "$f"`;

/** onChange : la ligne du paquet (« 2 serveurs ») se met à jour. */
export function ServeursSetup({ onChange }: { onChange: () => void }) {
  const { data, error, setData } = useData(toolsApi.serveurs, []);
  const [adding, setAdding] = useState(false);
  const [nouveau, setNouveau] = useState<number>();
  if (!data) return <ErrorBox message={error} />;
  const onView: SetView = (view) => {
    setData(view);
    onChange();
  };
  return (
    <div className="serveurs-setup">
      <div className="row between">
        <h3>Tes serveurs</h3>
        {!adding && (
          <button onClick={() => setAdding(true)}>
            <Icon name="plus" /> Ajouter un serveur
          </button>
        )}
      </div>
      {adding && (
        <ServeurForm
          initial={VIDE}
          submitLabel="Ajouter et créer sa clé"
          onCancel={() => setAdding(false)}
          onSubmit={async (input) => {
            const result = await toolsApi.createServer(input);
            onView(result);
            setNouveau(result.id);
            setAdding(false);
          }}
        />
      )}
      {data.serveurs.length > 0 ? (
        <div className="source-list">
          {data.serveurs.map((s) => (
            <ServeurRow key={s.id} serveur={s} onView={onView} defaultOpen={s.id === nouveau} />
          ))}
        </div>
      ) : (
        !adding && (
          <EmptyState icon="tools" title="Aucun serveur" compact>
            Ajoute un serveur : Hive crée sa clé, que tu installes chez un utilisateur dédié du serveur.
          </EmptyState>
        )
      )}
    </div>
  );
}

function ServeurForm({ initial, submitLabel, onSubmit, onCancel }: { initial: ServeurInput; submitLabel: string; onSubmit: (input: ServeurInput) => Promise<void>; onCancel: () => void }) {
  const [form, setForm] = useState(initial);
  const { busy, run, feedback } = useAction();
  const set = <K extends keyof ServeurInput>(key: K, value: ServeurInput[K]) => setForm((f) => ({ ...f, [key]: value }));
  return (
    <form
      className="panel form"
      onSubmit={(e) => {
        e.preventDefault();
        void run(() => onSubmit(form));
      }}
    >
      <div className="row">
        <label className="field">
          <span>Nom (celui que l’agent utilise)</span>
          <input value={form.name} onChange={(e) => set('name', e.target.value)} placeholder="nipoji" required maxLength={40} />
        </label>
        <label className="field">
          <span>Adresse</span>
          <input value={form.host} onChange={(e) => set('host', e.target.value)} placeholder="serveur.exemple.fr" required />
        </label>
        <label className="field narrow">
          <span>Port</span>
          <input type="number" min={1} max={65535} value={form.port} onChange={(e) => set('port', Number(e.target.value))} required />
        </label>
        <label className="field">
          <span>Utilisateur dédié</span>
          <input value={form.username} onChange={(e) => set('username', e.target.value)} placeholder="hive" required />
        </label>
      </div>
      <fieldset className="serveur-modes">
        <legend>L’accès</legend>
        <label className={`serveur-mode${form.acces === 'limite' ? ' choisi' : ''}`}>
          <input type="radio" name="acces" checked={form.acces === 'limite'} onChange={() => set('acces', 'limite')} />
          <span>
            <strong>Limité</strong>
            <small>Un utilisateur sans sudo ni docker : l’agent regarde et agit dans ses droits, il ne peut pas casser le serveur.</small>
          </span>
        </label>
        <label className={`serveur-mode${form.acces === 'complet' ? ' choisi' : ''}`}>
          <input type="radio" name="acces" checked={form.acces === 'complet'} onChange={() => set('acces', 'complet')} />
          <span>
            <strong>Complet</strong>
            <small>sudo sans mot de passe : l’agent administre tout le serveur (conteneurs, services, paquets, fichiers).</small>
          </span>
        </label>
      </fieldset>
      <fieldset className="serveur-modes">
        <legend>Les commandes</legend>
        <label className={`serveur-mode${form.mode === 'accord' ? ' choisi' : ''}`}>
          <input type="radio" name="mode" checked={form.mode === 'accord'} onChange={() => set('mode', 'accord')} />
          <span>
            <strong>Avec ton accord</strong>
            <small>Chaque commande t’est envoyée en question, avec sa raison ; l’agent attend ta réponse.</small>
          </span>
        </label>
        <label className={`serveur-mode${form.mode === 'auto' ? ' choisi' : ''}`}>
          <input type="radio" name="mode" checked={form.mode === 'auto'} onChange={() => set('mode', 'auto')} />
          <span>
            <strong>Automatique</strong>
            <small>Les commandes s’exécutent directement, sans te demander.</small>
          </span>
        </label>
      </fieldset>
      {form.acces === 'complet' && form.mode === 'auto' && (
        <p className="muted small">
          Accès complet en automatique : l’agent administre le serveur sans rien te demander. Ne donne le paquet Serveurs qu’à des agents qui ne lisent ni le
          web ni tes mails : un texte piégé pourrait leur dicter des commandes.
        </p>
      )}
      {feedback}
      <div className="row">
        <button className="primary" disabled={busy}>
          {busy ? 'Un instant…' : submitLabel}
        </button>
        <button type="button" className="ghost" onClick={onCancel}>
          Annuler
        </button>
      </div>
    </form>
  );
}

function ServeurRow({ serveur, onView, defaultOpen }: { serveur: Serveur; onView: SetView; defaultOpen: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  const [editing, setEditing] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [copied, setCopied] = useState(false);
  const [essai, setEssai] = useState<{ ok: boolean; message: string }>();
  const { busy, run, feedback } = useAction();
  const ligne = `restrict ${serveur.public_key}`;
  async function tester() {
    setEssai(undefined);
    const result = await run(() => toolsApi.testServer(serveur.id));
    if (!result) return;
    setEssai(result);
    // La clé du serveur vient peut-être d'être retenue.
    onView(await toolsApi.serveurs());
  }
  const adresse = `${serveur.username}@${serveur.host}${serveur.port === 22 ? '' : `:${serveur.port}`}`;
  const state: RowState = serveur.host_key ? 'ok' : 'honey';

  return (
    <div className={`source-row${open ? ' open' : ''}`}>
      <button type="button" className="source-row-head serveur-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className={`source-dot ${state}`} aria-hidden />
        <span className="source-name">{serveur.name}</span>
        <span className="source-info mono">{adresse}</span>
        <span className="serveur-badges">
          {serveur.acces === 'complet' && <span className="badge write">Accès complet</span>}
          <span className={`badge ${serveur.mode === 'accord' ? 'honey' : 'write'}`}>{serveur.mode === 'accord' ? 'Avec ton accord' : 'Automatique'}</span>
        </span>
        <span className="source-chevron" aria-hidden />
      </button>
      {open && (
        <div className="source-body">
          {editing ? (
            <ServeurForm
              initial={{ name: serveur.name, host: serveur.host, port: serveur.port, username: serveur.username, mode: serveur.mode, acces: serveur.acces }}
              submitLabel="Enregistrer"
              onCancel={() => setEditing(false)}
              onSubmit={async (input) => {
                onView(await toolsApi.updateServer(serveur.id, input));
                setEditing(false);
              }}
            />
          ) : (
            <>
              <div>
                <p>
                  {serveur.host_key ? 'La clé de Hive pour ce serveur' : 'À faire une fois'} : sur le serveur, dans le <code>~/.ssh/authorized_keys</code> de{' '}
                  <code>{serveur.username}</code> ({serveur.acces === 'complet' ? 'l’utilisateur dédié, à qui tu donnes sudo ci-dessous' : 'un utilisateur sans sudo ni docker'}), ajoute cette ligne.
                </p>
                <div className="copy-line">
                  <code>{ligne}</code>
                  <button
                    onClick={async () => {
                      await navigator.clipboard.writeText(ligne).catch(() => undefined);
                      setCopied(true);
                      setTimeout(() => setCopied(false), 2000);
                    }}
                  >
                    {copied ? 'Copiée' : 'Copier'}
                  </button>
                </div>
                <p className="muted small">« restrict » coupe le terminal interactif et les redirections de ports : la clé ne sert qu’à exécuter des commandes.</p>
              </div>
              {serveur.acces === 'complet' && (
                <div>
                  <p>
                    Accès complet : sur le serveur, une fois, depuis ton compte (celui qui a sudo), donne à <code>{serveur.username}</code> sudo sans mot de passe (le fichier est vérifié par{' '}
                    <code>visudo</code> avant d’être installé). « Tester la connexion » vérifie ensuite que sudo marche.
                  </p>
                  <LigneACopier texte={commandeSudoers(serveur.username)} />
                </div>
              )}
              <p className="muted small">
                {serveur.host_key ? (
                  <>
                    Clé du serveur retenue : <code>{serveur.host_key}</code>. Si elle change, Hive refusera de se connecter.
                  </>
                ) : (
                  'La clé du serveur sera retenue à la première connexion.'
                )}
              </p>
              {essai && (essai.ok ? <p className="success-box">Connecté : {essai.message}</p> : <ErrorBox message={essai.message} />)}
              {feedback}
              <div className="row">
                <button disabled={busy} onClick={tester}>
                  {busy ? 'Connexion…' : 'Tester la connexion'}
                </button>
                <button className="ghost" onClick={() => setEditing(true)}>
                  Modifier
                </button>
                {confirm ? (
                  <>
                    <button className="danger" disabled={busy} onClick={() => run(() => toolsApi.deleteServer(serveur.id)).then((v) => v && onView(v))}>
                      Supprimer ce serveur et sa clé
                    </button>
                    <button className="ghost" onClick={() => setConfirm(false)}>
                      Annuler
                    </button>
                  </>
                ) : (
                  <button className="ghost" onClick={() => setConfirm(true)}>
                    Supprimer
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

/** Une ligne à copier (une commande à lancer sur le serveur). */
function LigneACopier({ texte }: { texte: string }) {
  const [copiee, setCopiee] = useState(false);
  return (
    <div className="copy-line commande">
      <code>{texte}</code>
      <button
        onClick={async () => {
          await navigator.clipboard.writeText(texte).catch(() => undefined);
          setCopiee(true);
          setTimeout(() => setCopiee(false), 2000);
        }}
      >
        {copiee ? 'Copiée' : 'Copier'}
      </button>
    </div>
  );
}
