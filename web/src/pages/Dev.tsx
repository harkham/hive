// Développement : Claude Code travaille sur tes dépôts avec ton abonnement (une branche et une pull request par tâche),
// et exécute des commandes sur tes serveurs avec ton accord. En haut, la réserve : la semaine de l'abonnement en
// alvéoles, et le seuil à partir duquel Hive ne lance plus rien.
import { useMemo, useState, type ReactNode } from 'react';
import { api, devApi, type DevProjet, type DevServeur, type DevServeurInput, type DevView, type GithubRepo, type UsageWindow } from '../api';
import { describeCron } from '../cron-text';
import { ago, dateTime, EmptyState, ErrorBox, go, HexGlyph, Icon, StatusBadge, useData, type AgentState, type RowState } from '../lib';

type SetView = (view: DevView) => void;

/** Une action avec son état : en cours, réussie (un message) ou en erreur. */
function useAction() {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string }>();
  async function run<T>(action: () => Promise<T>, success?: string | ((result: T) => string)): Promise<T | undefined> {
    setBusy(true);
    setMessage(undefined);
    try {
      const result = await action();
      if (success) setMessage({ ok: true, text: typeof success === 'function' ? success(result) : success });
      return result;
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : String(e) });
      return undefined;
    } finally {
      setBusy(false);
    }
  }
  const feedback = message ? message.ok ? <p className="success-box">{message.text}</p> : <ErrorBox message={message.text} /> : null;
  return { busy, run, feedback, clear: () => setMessage(undefined) };
}

/** « aujourd’hui à 15 h », « demain à 1 h 10 », « vendredi à 3 h ». */
function quand(iso: string | null): string {
  if (!iso) return 'bientôt';
  const date = new Date(iso);
  const jour = new Date(date).setHours(0, 0, 0, 0);
  const aujourdhui = new Date().setHours(0, 0, 0, 0);
  const ecart = Math.round((jour - aujourdhui) / 86_400_000);
  const nom = ecart === 0 ? 'aujourd’hui' : ecart === 1 ? 'demain' : date.toLocaleDateString('fr-FR', { weekday: 'long' });
  const minutes = date.getMinutes();
  return `${nom} à ${date.getHours()}\u00a0h${minutes ? `\u00a0${String(minutes).padStart(2, '0')}` : ''}`;
}

const pourcent = (w: UsageWindow | null | undefined) => (w ? Math.round(w.utilization * 100) : null);

export function DevPage() {
  const { data: view, error, setData } = useData(devApi.view, [], 6000);

  return (
    <>
      <header className="page-head hex-field">
        <div>
          <h1>Développement</h1>
          <p className="lead">
            Claude Code travaille sur tes dépôts avec ton abonnement : une branche et une pull request par tâche. Sur tes serveurs, chaque commande
            peut attendre ton accord.
          </p>
        </div>
      </header>
      <ErrorBox message={error} />

      {view && !view.abonnement.installe && (
        <div className="attention static">
          <Icon name="code" />
          <span>Claude Code n’est pas installé sur ce serveur : les projets ne peuvent pas encore travailler ici.</span>
        </div>
      )}

      {view && (
        <>
          <Reserve view={view} onView={setData} />
          <Projets view={view} onView={setData} />
          <Serveurs view={view} onView={setData} />
          <Comptes view={view} onView={setData} />
        </>
      )}
    </>
  );
}

// ---- La réserve : la semaine de l'abonnement, et le seuil

function Reserve({ view, onView }: { view: DevView; onView: SetView }) {
  const { abonnement } = view;
  const { busy, run, feedback } = useAction();
  const [limit, setLimit] = useState<number>();
  const weekLimit = limit ?? abonnement.settings.weekLimit;
  const week = abonnement.usage?.week ?? null;
  const session = abonnement.usage?.session ?? null;
  const used = pourcent(week);

  if (!abonnement.token) {
    return (
      <section className="panel dev-reserve dev-reserve-vide" aria-labelledby="reserve-titre">
        <h2 id="reserve-titre">Ton abonnement Claude Code</h2>
        <p className="muted">
          Les projets travaillent avec ton abonnement (Pro, Max…), pas avec la clé API. Dans ton terminal, lance <code>claude setup-token</code>, puis
          colle ici le token qu’il affiche. Il va dans le coffre et ne sera plus affiché.
        </p>
        <TokenForm placeholder="sk-ant-oat01-…" label="Token de l’abonnement" save={(token) => devApi.saveClaudeToken(token)} onView={onView} />
      </section>
    );
  }

  return (
    <section className="panel dev-reserve" aria-labelledby="reserve-titre">
      <div className="dev-reserve-jauge">
        <h2 id="reserve-titre" className="sr-only">
          Ta semaine d’abonnement
        </h2>
        <Rayon used={week?.utilization ?? null} limit={weekLimit / 100} />
        <div className="dev-reserve-chiffre">
          <strong className={abonnement.depasse ? 'bad-text' : undefined}>{used === null ? '—' : `${used}\u202f%`}</strong>
          <span>{used === null ? 'niveau de la semaine pas encore connu' : 'de ta semaine utilisés'}</span>
        </div>
      </div>

      <div className="dev-reserve-texte">
        <p>
          {abonnement.depasse
            ? `Seuil atteint : rien ne se lance avant la remise à zéro, ${quand(week?.resetsAt ?? null)}.`
            : used === null
              ? `Hive s’arrête à ${weekLimit}\u202f% de la semaine. Le niveau arrive à la première tâche, ou avec « Actualiser ».`
              : `Hive s’arrête à ${weekLimit}\u202f% : il reste ${Math.max(0, weekLimit - used)} points pour ses tâches avant la remise à zéro, ${quand(week?.resetsAt ?? null)}.`}
        </p>
        {session && (
          <div className="dev-session" title={`Remise à zéro ${quand(session.resetsAt)}`}>
            <span>Session de 5 heures</span>
            <span className="dev-session-barre" aria-hidden>
              <span style={{ width: `${Math.min(100, pourcent(session) ?? 0)}%` }} />
            </span>
            <span className="mono">{`${pourcent(session)}\u202f%`}</span>
          </div>
        )}
        <div className="row dev-reserve-actions">
          <label className="dev-seuil">
            <span>S’arrêter à</span>
            <input
              type="number"
              min={5}
              max={100}
              step={5}
              value={weekLimit}
              onChange={(e) => setLimit(Number(e.target.value))}
              aria-label="Seuil, en pourcentage de la semaine"
            />
            <span>% de la semaine</span>
          </label>
          {limit !== undefined && limit !== abonnement.settings.weekLimit && (
            <button className="primary" disabled={busy || !Number.isInteger(limit) || limit < 1 || limit > 100} onClick={() => run(() => devApi.saveLimits({ weekLimit: limit })).then((v) => v && (onView(v), setLimit(undefined)))}>
              Enregistrer
            </button>
          )}
          <button className="ghost" disabled={busy} onClick={() => run(() => devApi.refreshUsage()).then((v) => v && onView(v))} title="Une toute petite requête à Claude Code, qui consomme un peu de la session">
            {busy ? 'Un instant…' : 'Actualiser'}
          </button>
        </div>
        {abonnement.usage && <p className="muted small">Niveau donné par Claude Code {ago(abonnement.usage.at)}.</p>}
        {feedback}
      </div>
    </section>
  );
}

/**
 * La semaine en alvéoles : vingt cellules de 5 %, qui se remplissent de miel dans l'ordre. Celles au-delà du seuil
 * sont hachurées : c'est la part gardée pour toi. Une cellule entamée se remplit à moitié, depuis le bas.
 */
function Rayon({ used, limit }: { used: number | null; limit: number }) {
  const CELLS = 20;
  const r = 14;
  const w = Math.sqrt(3) * r;
  const cells = Array.from({ length: CELLS }, (_, i) => {
    const col = Math.floor(i / 2);
    const row = i % 2;
    const cx = w / 2 + col * w + (row ? w / 2 : 0) + 1;
    const cy = r + row * 1.5 * r + 1;
    const start = i / CELLS;
    const fill = used === null ? 0 : Math.max(0, Math.min(1, (used - start) * CELLS));
    return { i, cx, cy, fill, reserve: start >= limit - 1e-9 };
  });
  const hex = (cx: number, cy: number, rr: number) => {
    const hw = (Math.sqrt(3) * rr) / 2;
    return `M${cx} ${cy - rr}L${cx + hw} ${cy - rr / 2}V${cy + rr / 2}L${cx} ${cy + rr}L${cx - hw} ${cy + rr / 2}V${cy - rr / 2}Z`;
  };
  const width = (CELLS / 2) * w + w / 2 + 2;
  const height = 3.5 * r + 2;
  const label = used === null ? 'Niveau inconnu' : `${Math.round(used * 100)} % de la semaine utilisés, seuil à ${Math.round(limit * 100)} %`;
  return (
    <svg className="dev-rayon" viewBox={`0 0 ${width} ${height}`} role="img" aria-label={label}>
      <defs>
        <pattern id="dev-hachures" width="4" height="4" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <line x1="0" y1="0" x2="0" y2="4" className="dev-hachure" />
        </pattern>
        {cells.map((c) => (
          <clipPath key={c.i} id={`dev-cellule-${c.i}`}>
            <path d={hex(c.cx, c.cy, r - 1.6)} />
          </clipPath>
        ))}
      </defs>
      {cells.map((c) => (
        <g key={c.i} className={`dev-cellule${c.reserve ? ' reserve' : ''}${c.fill > 0 && c.reserve ? ' au-dela' : ''}`} style={{ ['--i' as string]: c.i }}>
          <path className="dev-cellule-fond" d={hex(c.cx, c.cy, r - 1.6)} />
          {c.fill > 0 && (
            <rect
              className="dev-cellule-miel"
              clipPath={`url(#dev-cellule-${c.i})`}
              x={c.cx - w / 2}
              y={c.cy + r - 2 * r * c.fill}
              width={w}
              height={2 * r * c.fill}
            />
          )}
        </g>
      ))}
    </svg>
  );
}

// ---- Les projets

/** « 3 à faire, 1 bloqué » : ce qui attend, sans les tickets finis. */
function resumeTickets(p: DevProjet): string {
  const t = p.tickets;
  return [
    t.a_faire ? `${t.a_faire} à faire` : '',
    t.en_cours ? `${t.en_cours} en cours` : '',
    t.bloque ? `${t.bloque} bloqué${t.bloque > 1 ? 's' : ''}` : '',
    t.a_valider ? `${t.a_valider} à valider` : '',
  ]
    .filter(Boolean)
    .join(', ');
}

const etatProjet = (p: DevProjet): AgentState => (p.running ? 'running' : p.settings.enabled && p.settings.schedule ? 'scheduled' : 'manual');

function Projets({ view, onView }: { view: DevView; onView: SetView }) {
  const [connecting, setConnecting] = useState(false);
  return (
    <section aria-labelledby="projets-titre">
      <div className="row between dev-section-head">
        <h2 id="projets-titre">Projets</h2>
        {view.projets.length > 0 && !connecting && (
          <button className="primary" onClick={() => setConnecting(true)}>
            <Icon name="plus" /> Connecter un dépôt
          </button>
        )}
      </div>
      {connecting && <Connexion view={view} onView={onView} onClose={() => setConnecting(false)} />}
      {view.projets.length > 0 ? (
        <div className="dev-projets">
          {view.projets.map((p) => (
            <ProjetRow key={p.agentId} projet={p} onView={onView} />
          ))}
        </div>
      ) : (
        !connecting && (
          <EmptyState
            icon="code"
            title="Aucun projet pour l’instant"
            compact
            action={
              <button className="primary" onClick={() => setConnecting(true)}>
                Connecter un dépôt
              </button>
            }
          >
            Hive clone le dépôt et lui crée un agent Claude Code. Ses instructions vont dans le CLAUDE.md du dépôt ; son horaire, dans ses réglages.
          </EmptyState>
        )
      )}
    </section>
  );
}

function ProjetRow({ projet, onView }: { projet: DevProjet; onView: SetView }) {
  const { busy, run, feedback } = useAction();
  const [confirm, setConfirm] = useState(false);
  const state = etatProjet(projet);
  const repo = projet.depot?.repo ?? projet.espace.repo;

  return (
    <article className={`dev-projet ${state}`}>
      <div className="dev-projet-id">
        <HexGlyph state={state} size={20} />
        <div>
          <a className="dev-projet-nom" href={`#/dev/${projet.agentId}`}>
            {projet.name}
          </a>
          <span className="mono dev-projet-repo">{repo ?? (projet.espace.ready ? 'projet local, sans GitHub' : 'pas encore de dépôt')}</span>
        </div>
      </div>

      <dl className="dev-projet-faits">
        <div>
          <dt>Quand</dt>
          <dd>
            {projet.running ? (
              <span className="badge info">Au travail</span>
            ) : projet.settings.enabled && projet.settings.schedule ? (
              <span title={projet.nextRun ? dateTime(projet.nextRun) : undefined}>{describeCron(projet.settings.schedule)}</span>
            ) : (
              <span className="muted">À la demande</span>
            )}
          </dd>
        </div>
        <div>
          <dt>Dernière tâche</dt>
          <dd>
            {projet.lastRun ? (
              <a className="dev-lien-discret" href={`#/runs/${projet.lastRun.id}`}>
                <StatusBadge status={projet.lastRun.status} /> <span className="muted">{ago(projet.lastRun.started_at)}</span>
              </a>
            ) : (
              <span className="muted">Jamais lancé</span>
            )}
          </dd>
        </div>
        <div>
          <dt>Tickets</dt>
          <dd>
            {resumeTickets(projet) || <span className="muted">Aucun</span>}
          </dd>
        </div>
      </dl>

      <div className="dev-projet-actions">
        <button disabled={busy || projet.running || !projet.espace.ready} onClick={() => run(() => api.startRun(projet.agentId, '', false)).then((r) => r && go(`#/runs/${r.runId}`))}>
          <Icon name="play" /> Lancer
        </button>
        <a className="button ghost" href={`#/agents/${projet.agentId}/reglages`} title="Horaire, modèle et outils de l’agent">
          Réglages
        </a>
        {confirm ? (
          <>
            <button className="danger" disabled={busy} onClick={() => run(() => devApi.removeProject(projet.agentId)).then((v) => v && onView(v))}>
              Retirer l’agent et son clone
            </button>
            <button className="ghost" onClick={() => setConfirm(false)}>
              Annuler
            </button>
          </>
        ) : (
          <button className="ghost" onClick={() => setConfirm(true)} aria-label={`Retirer ${projet.name}`}>
            Retirer
          </button>
        )}
      </div>
      {confirm && (
        <p className="muted small dev-projet-note">
          L’agent, ses réglages et le clone sont supprimés, avec les branches qui n’ont pas été poussées. Le dépôt GitHub n’est pas touché.
        </p>
      )}
      {feedback}
    </article>
  );
}

/** Connecter un dépôt : le jeton GitHub d'abord s'il manque, puis la liste des dépôts qu'il ouvre. */
function Connexion({ view, onView, onClose }: { view: DevView; onView: SetView; onClose: () => void }) {
  return (
    <section className="panel dev-connexion" aria-label="Connecter un dépôt">
      <div className="row between">
        <h3>{view.github.connecte ? 'Quel dépôt ?' : 'D’abord, ton jeton GitHub'}</h3>
        <button className="ghost" onClick={onClose} aria-label="Fermer">
          <Icon name="close" />
        </button>
      </div>
      {view.github.connecte ? <ListeDepots view={view} onView={onView} onDone={onClose} /> : <GithubAide onView={onView} />}
    </section>
  );
}

function GithubAide({ onView }: { onView: SetView }) {
  return (
    <>
      <ol className="steps">
        <li>
          Sur GitHub, crée un{' '}
          <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noreferrer">
            jeton « fine-grained »
          </a>{' '}
          limité aux dépôts que Claude Code peut toucher.
        </li>
        <li>
          Permissions : <strong>Contents</strong> et <strong>Pull requests</strong> en lecture et écriture. Rien d’autre, surtout pas Workflows.
        </li>
        <li>Colle-le ici : il est vérifié auprès de GitHub, puis rangé dans le coffre.</li>
      </ol>
      <TokenForm placeholder="github_pat_…" label="Jeton GitHub" save={(token) => devApi.saveGithubToken(token)} onView={onView} />
    </>
  );
}

function ListeDepots({ view, onView, onDone }: { view: DevView; onView: SetView; onDone: () => void }) {
  const { data: repos, error } = useData(devApi.githubRepos, []);
  const [filter, setFilter] = useState('');
  const { busy, run, feedback } = useAction();
  const connected = new Set(view.projets.map((p) => p.depot?.repo).filter(Boolean));
  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return (repos ?? []).filter((r) => !q || r.fullName.toLowerCase().includes(q) || r.description?.toLowerCase().includes(q)).slice(0, 40);
  }, [repos, filter]);

  async function connect(repo: GithubRepo) {
    const result = await run(() => devApi.connectRepo(repo.fullName));
    if (result) {
      onView(result);
      onDone();
    }
  }

  return (
    <>
      <input type="search" placeholder="Chercher un dépôt" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Chercher un dépôt" />
      <ErrorBox message={error} />
      {!repos && !error && <p className="muted small">Les dépôts arrivent de GitHub…</p>}
      {repos?.length === 0 && <p className="muted">Ce jeton n’ouvre aucun dépôt : ajoute-en dans ses réglages sur GitHub.</p>}
      <ul className="dev-depots">
        {shown.map((repo) => (
          <li key={repo.fullName}>
            <div>
              <span className="mono">{repo.fullName}</span>
              {repo.private && <span className="badge muted">privé</span>}
              {repo.description && <p className="muted small">{repo.description}</p>}
            </div>
            <span className="muted small">{repo.pushedAt ? ago(repo.pushedAt) : ''}</span>
            {connected.has(repo.fullName) ? (
              <span className="badge ok">Connecté</span>
            ) : (
              <button disabled={busy} onClick={() => connect(repo)}>
                {busy ? 'Clonage…' : 'Connecter'}
              </button>
            )}
          </li>
        ))}
      </ul>
      {feedback}
    </>
  );
}

// ---- Les serveurs

const VIDE: DevServeurInput = { name: '', host: '', port: 22, username: '', mode: 'accord', acces: 'limite' };

/**
 * Sur le serveur, une fois : sudo sans mot de passe pour l'utilisateur, vérifié par visudo avant d'être installé (un
 * fichier temporaire à nom aléatoire, que personne d'autre ne peut remplacer entre la vérification et l'installation).
 * Le fichier installé n'a ni « . » ni « ~ » dans son nom : sudo l'ignorerait (comme fichierSudoers côté serveur).
 */
const commandeSudoers = (user: string) =>
  `f=$(mktemp) && echo '${user} ALL=(ALL) NOPASSWD: ALL' > "$f" && sudo visudo -cf "$f" && sudo install -m 440 -o root -g root "$f" /etc/sudoers.d/${user.replace(/[.~]/g, '_')} && rm "$f"`;

function Serveurs({ view, onView }: { view: DevView; onView: SetView }) {
  const [adding, setAdding] = useState(false);
  const [nouveau, setNouveau] = useState<number>();
  return (
    <section aria-labelledby="serveurs-titre">
      <div className="row between dev-section-head">
        <h2 id="serveurs-titre">Serveurs</h2>
        {!adding && (
          <button onClick={() => setAdding(true)}>
            <Icon name="plus" /> Ajouter un serveur
          </button>
        )}
      </div>
      <p className="muted dev-section-lead">
        Un agent qui a le paquet Serveurs (onglet Outils) y exécute des commandes en SSH, avec une clé créée par Hive pour chaque serveur.
      </p>
      {adding && (
        <ServeurForm
          initial={VIDE}
          submitLabel="Ajouter et créer sa clé"
          onCancel={() => setAdding(false)}
          onSubmit={async (input) => {
            const result = await devApi.createServer(input);
            onView(result);
            setNouveau(result.id);
            setAdding(false);
          }}
        />
      )}
      {view.serveurs.length > 0 ? (
        <div className="source-list">
          {view.serveurs.map((s) => (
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
    </section>
  );
}

function ServeurForm({ initial, submitLabel, onSubmit, onCancel }: { initial: DevServeurInput; submitLabel: string; onSubmit: (input: DevServeurInput) => Promise<void>; onCancel: () => void }) {
  const [form, setForm] = useState(initial);
  const { busy, run, feedback } = useAction();
  const set = <K extends keyof DevServeurInput>(key: K, value: DevServeurInput[K]) => setForm((f) => ({ ...f, [key]: value }));
  return (
    <form
      className="panel form dev-serveur-form"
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
      <fieldset className="dev-modes">
        <legend>L’accès</legend>
        <label className={`dev-mode${form.acces === 'limite' ? ' choisi' : ''}`}>
          <input type="radio" name="acces" checked={form.acces === 'limite'} onChange={() => set('acces', 'limite')} />
          <span>
            <strong>Limité</strong>
            <small>Un utilisateur sans sudo ni docker : l’agent regarde et agit dans ses droits, il ne peut pas casser le serveur.</small>
          </span>
        </label>
        <label className={`dev-mode${form.acces === 'complet' ? ' choisi' : ''}`}>
          <input type="radio" name="acces" checked={form.acces === 'complet'} onChange={() => set('acces', 'complet')} />
          <span>
            <strong>Complet</strong>
            <small>sudo sans mot de passe : l’agent administre tout le serveur (conteneurs, services, paquets, fichiers).</small>
          </span>
        </label>
      </fieldset>
      <fieldset className="dev-modes">
        <legend>Les commandes</legend>
        <label className={`dev-mode${form.mode === 'accord' ? ' choisi' : ''}`}>
          <input type="radio" name="mode" checked={form.mode === 'accord'} onChange={() => set('mode', 'accord')} />
          <span>
            <strong>Avec ton accord</strong>
            <small>Chaque commande t’est envoyée en question, avec sa raison ; l’agent attend ta réponse.</small>
          </span>
        </label>
        <label className={`dev-mode${form.mode === 'auto' ? ' choisi' : ''}`}>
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

function ServeurRow({ serveur, onView, defaultOpen }: { serveur: DevServeur; onView: SetView; defaultOpen: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  const [editing, setEditing] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [copied, setCopied] = useState(false);
  const [essai, setEssai] = useState<{ ok: boolean; message: string }>();
  const { busy, run, feedback } = useAction();
  const ligne = `restrict ${serveur.public_key}`;
  async function tester() {
    setEssai(undefined);
    const result = await run(() => devApi.testServer(serveur.id));
    if (!result) return;
    setEssai(result);
    // La clé du serveur vient peut-être d'être retenue.
    onView(await devApi.view());
  }
  const adresse = `${serveur.username}@${serveur.host}${serveur.port === 22 ? '' : `:${serveur.port}`}`;
  const state: RowState = serveur.host_key ? 'ok' : 'honey';

  return (
    <div className={`source-row${open ? ' open' : ''}`}>
      <button type="button" className="source-row-head dev-serveur-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className={`source-dot ${state}`} aria-hidden />
        <span className="source-name">{serveur.name}</span>
        <span className="source-info mono">{adresse}</span>
        <span className="dev-serveur-badges">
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
                onView(await devApi.updateServer(serveur.id, input));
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
                    <button className="danger" disabled={busy} onClick={() => run(() => devApi.deleteServer(serveur.id)).then((v) => v && onView(v))}>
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

// ---- Les comptes : le token de l'abonnement et le jeton GitHub

function Comptes({ view, onView }: { view: DevView; onView: SetView }) {
  const { abonnement, github } = view;
  return (
    <section aria-labelledby="comptes-titre">
      <h2 id="comptes-titre" className="section-title">
        Comptes
      </h2>
      <div className="source-list">
        <CompteRow
          id="compte-claude"
          state={abonnement.token ? 'ok' : 'bad'}
          name="Claude Code"
          info={abonnement.token ? `Token de l’abonnement dans le coffre${abonnement.installe ? `, version ${abonnement.installe.split(' ')[0]}` : ''}` : 'Aucun token d’abonnement'}
        >
          <p className="muted small">
            Créé avec <code>claude setup-token</code> dans ton terminal, valable un an. Ne le colle jamais dans une conversation.
          </p>
          <TokenForm
            placeholder="sk-ant-oat01-…"
            label={abonnement.token ? 'Remplacer par un nouveau token' : 'Token de l’abonnement'}
            save={(token) => devApi.saveClaudeToken(token)}
            onView={onView}
            forget={abonnement.token ? () => devApi.forgetClaudeToken() : undefined}
          />
        </CompteRow>
        <CompteRow id="compte-github" state={github.connecte ? 'ok' : 'honey'} name="GitHub" info={github.connecte ? `Connecté${github.compte ? ` : ${github.compte}` : ''}` : 'Aucun jeton : pas de dépôt à connecter'}>
          {github.connecte ? (
            <TokenForm placeholder="github_pat_…" label="Remplacer par un nouveau jeton" save={(token) => devApi.saveGithubToken(token)} onView={onView} forget={() => devApi.forgetGithubToken()} />
          ) : (
            <GithubAide onView={onView} />
          )}
        </CompteRow>
      </div>
    </section>
  );
}

function CompteRow({ id, state, name, info, children }: { id: string; state: RowState; name: string; info: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={`source-row${open ? ' open' : ''}`}>
      <button type="button" className="source-row-head" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        <span className={`source-dot ${state}`} aria-hidden />
        <span className="source-name">{name}</span>
        <span className={`source-info ${state}`}>{info}</span>
        <span className="source-count" />
        <span className="source-chevron" aria-hidden />
      </button>
      {open && (
        <div className="source-body" id={id}>
          {children}
        </div>
      )}
    </div>
  );
}

function TokenForm({ placeholder, label, save, onView, forget }: { placeholder: string; label: string; save: (token: string) => Promise<DevView>; onView: SetView; forget?: () => Promise<DevView> }) {
  const [token, setToken] = useState('');
  const { busy, run, feedback } = useAction();
  const submit = () =>
    run(() => save(token), 'Enregistré dans le coffre.').then((v) => {
      if (v) {
        setToken('');
        onView(v);
      }
    });
  return (
    <>
      <form
        className="row form-pair with-action"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <label className="field">
          <span>{label}</span>
          <input type="password" autoComplete="off" placeholder={placeholder} value={token} onChange={(e) => setToken(e.target.value)} />
        </label>
        <button className="primary" disabled={!token || busy}>
          {busy ? 'Vérification…' : 'Enregistrer'}
        </button>
        {forget && (
          <button type="button" className="ghost" disabled={busy} onClick={() => run(forget, 'Retiré du coffre.').then((v) => v && onView(v))}>
            Retirer
          </button>
        )}
      </form>
      {feedback}
    </>
  );
}
