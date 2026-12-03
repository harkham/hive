// La page d'un projet de la section Développement : son tableau de tickets (ce que Claude Code doit faire) et la vue
// de son dépôt (branches de Hive, pull requests, derniers commits, modifications non commitées).
import { useEffect, useRef, useState } from 'react';
import { projetApi, ticketApi, type DevProjetDetail, type EtatPullRequest, type ModePublication, type StatutTicket, type Ticket, type Verification } from '../api';
import { Markdown } from '../markdown';
import { ago, dateTime, ErrorBox, Fold, Icon, useData } from '../lib';

export function DevProjetPage({ id }: { id: string }) {
  const { data: projet, error, reload } = useData(() => projetApi.projet(id), [id], 8000);

  return (
    <>
      <a className="crumb" href="#/dev">
        <Icon name="back" size={15} /> Développement
      </a>
      <header className="page-head hex-field">
        <div>
          <h1>
            {projet?.name ?? id}
            {projet?.running && <span className="badge info">Au travail</span>}
          </h1>
          {projet && (
            <p className="lead">
              {projet.depot ? (
                <>
                  <a href={`https://github.com/${projet.depot.repo}`} target="_blank" rel="noreferrer">
                    {projet.depot.repo}
                  </a>
                  , branche principale <code>{projet.vue.principale ?? projet.depot.defaultBranch}</code>.
                </>
              ) : (
                'Projet local, sans GitHub.'
              )}{' '}
              {projet.lastRun ? (
                <>
                  Dernière exécution{' '}
                  <a href={`#/runs/${projet.lastRun.id}`} title={dateTime(projet.lastRun.started_at)}>
                    {ago(projet.lastRun.started_at)}
                  </a>
                  .
                </>
              ) : null}
            </p>
          )}
        </div>
        <div className="head-actions">
          <a className="button ghost" href={`#/agents/${id}/reglages`}>
            Réglages de l’agent
          </a>
        </div>
      </header>
      <ErrorBox message={error} />
      {projet && <VerificationProjet projet={projet} onChange={reload} />}
      {projet && <AdvisorProjet projet={projet} onChange={reload} />}
      {projet?.depot && <ModeFusion projet={projet} onChange={reload} />}
      {projet && <Tickets projet={projet} onChange={reload} />}
      {projet && <Depot projet={projet} onChange={reload} />}
    </>
  );
}

// ---- La vérification : la commande que Hive lance lui-même après le travail

function VerificationProjet({ projet, onChange }: { projet: DevProjetDetail; onChange: () => void }) {
  const [commande, setCommande] = useState(projet.verification ?? '');
  const { busy, run, erreur } = useAction();
  const modifiee = commande.trim() !== (projet.verification ?? '');
  return (
    <section className="verification-projet" aria-labelledby="verification-titre">
      <form
        className="row form-pair with-action"
        onSubmit={(e) => {
          e.preventDefault();
          void run(() => projetApi.verification(projet.id, commande.trim() || null)).then((ok) => ok && onChange());
        }}
      >
        <label className="field">
          <span id="verification-titre">Vérification, lancée par Hive après chaque travail</span>
          <input className="mono" value={commande} onChange={(e) => setCommande(e.target.value)} placeholder="pnpm install --frozen-lockfile && pnpm typecheck && pnpm test" />
        </label>
        {modifiee && (
          <button className="primary" disabled={busy}>
            Enregistrer
          </button>
        )}
      </form>
      <p className="muted small">
        Toujours de la même façon : l’entrée fermée, <code>CI=true</code>, 10 minutes au plus. Le résultat va sur le ticket et dans la pull request ;
        ratée, pas de fusion automatique. Vide : aucune vérification (Claude Code vérifie seul, comme il peut).
      </p>
      <ErrorBox message={erreur} />
    </section>
  );
}

// ---- L'advisor : Claude Code consulte Fable, un modèle plus fort, quand il le juge utile

function AdvisorProjet({ projet, onChange }: { projet: DevProjetDetail; onChange: () => void }) {
  const { busy, run, erreur } = useAction();
  return (
    <section className="advisor-projet" aria-labelledby="advisor-titre">
      <label className="switch">
        <input type="checkbox" checked={projet.advisor} disabled={busy} onChange={(e) => void run(() => projetApi.advisor(projet.id, e.target.checked)).then((ok) => ok && onChange())} />
        <span className="switch-track" aria-hidden />
        <span id="advisor-titre">Advisor Fable : Claude Code demande l’avis d’un modèle plus fort</span>
      </label>
      <p className="muted small">
        Claude Code le consulte quand il le juge utile, en général avant de se lancer et avant de conclure ; le journal montre chaque consultation. Chacune relit
        toute la conversation : elle compte dans la semaine de l’abonnement, et le seuil s’atteint plus vite.
      </p>
      <ErrorBox message={erreur} />
    </section>
  );
}

// ---- Après le travail : le mode de fusion

const MODES: Array<{ mode: ModePublication; titre: string; detail: (principale: string) => string }> = [
  { mode: 'pr', titre: 'Pull request', detail: () => 'Hive ouvre une pull request ; tu relis et tu fusionnes. Le ticket attend dans « À valider ».' },
  {
    mode: 'fusion',
    titre: 'Fusion automatique',
    detail: () => 'Hive ouvre la pull request et la fusionne lui-même (un seul commit). Si GitHub refuse (conflit, vérifications), elle attend ta décision.',
  },
  {
    mode: 'main',
    titre: 'Directement sur main',
    detail: (principale) => `Hive pousse sur ${principale}, sans pull request ni relecture. S’il a bougé entre-temps, une pull request à la place.`,
  },
];

function ModeFusion({ projet, onChange }: { projet: DevProjetDetail; onChange: () => void }) {
  const actuel = projet.depot?.publication ?? 'pr';
  const principale = projet.vue.principale ?? projet.depot?.defaultBranch ?? 'main';
  const { busy, run, erreur } = useAction();
  return (
    <section className="mode-fusion" aria-labelledby="fusion-titre">
      <h2 id="fusion-titre" className="sr-only">
        Après le travail
      </h2>
      <fieldset>
        <legend>Après chaque travail</legend>
        <div className="mode-fusion-choix">
          {MODES.map((m) => (
            <label key={m.mode} className={actuel === m.mode ? 'choisi' : undefined}>
              <input type="radio" name="fusion" checked={actuel === m.mode} disabled={busy} onChange={() => run(() => projetApi.publication(projet.id, m.mode)).then((ok) => ok && onChange())} />
              <span>
                <strong>{m.titre.replace('main', principale)}</strong>
                <small>{m.detail(principale)}</small>
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      {actuel !== 'pr' && <p className="muted small">Sans relecture, une erreur de Claude Code arrive dans {principale} : à réserver aux projets qui ont des tests.</p>}
      <ErrorBox message={erreur} />
    </section>
  );
}

// ---- Les tickets

const COLONNES: Array<{ statut: StatutTicket; titre: string; ton: string; vide: string }> = [
  { statut: 'a_faire', titre: 'À faire', ton: 'neutre', vide: 'Ajoute un ticket : un titre, et ce que Claude Code doit savoir.' },
  { statut: 'en_cours', titre: 'En cours', ton: 'info', vide: 'Personne n’y travaille en ce moment.' },
  { statut: 'bloque', titre: 'Bloqué', ton: 'honey', vide: 'Aucune question en attente.' },
  { statut: 'a_valider', titre: 'À valider', ton: 'write', vide: 'Rien à relire.' },
  { statut: 'fini', titre: 'Fini', ton: 'ok', vide: 'Rien de fini pour l’instant.' },
];
const TITRE = Object.fromEntries(COLONNES.map((c) => [c.statut, c.titre])) as Record<StatutTicket, string>;

function Tickets({ projet, onChange }: { projet: DevProjetDetail; onChange: () => void }) {
  const [choisi, setChoisi] = useState<number | null>(null);
  const [creation, setCreation] = useState(false);
  const [traitement, setTraitement] = useState(false);
  // Les tickets cochés, pour « ceux que je coche ».
  const [coches, setCoches] = useState<number[]>([]);
  const [cocher, setCocher] = useState(false);
  // Sur téléphone, une colonne à la fois.
  const [colonne, setColonne] = useState<StatutTicket>('a_faire');
  const ticket = projet.tickets.find((t) => t.id === choisi) ?? null;
  const parStatut = (statut: StatutTicket) => projet.tickets.filter((t) => t.statut === statut);

  return (
    <section aria-labelledby="tickets-titre">
      <div className="row between dev-section-head">
        <h2 id="tickets-titre">Tickets</h2>
        <div className="row">
          {!traitement && (
            <button disabled={projet.running || !parStatut('a_faire').length} onClick={() => setTraitement(true)} title={projet.running ? 'Claude Code travaille déjà sur ce projet' : undefined}>
              <Icon name="play" /> Traiter…
            </button>
          )}
          {!creation && (
            <button className="primary" onClick={() => setCreation(true)}>
              <Icon name="plus" /> Ticket
            </button>
          )}
        </div>
      </div>
      {traitement && (
        <Traitement
          projet={projet}
          coches={coches}
          onCocher={setCocher}
          onDone={() => {
            setTraitement(false);
            setCocher(false);
            setCoches([]);
            onChange();
          }}
          onCancel={() => {
            setTraitement(false);
            setCocher(false);
          }}
        />
      )}
      {creation && (
        <NouveauTicket
          projet={projet.id}
          onDone={(cree) => {
            setCreation(false);
            if (cree) {
              setChoisi(null);
              onChange();
            }
          }}
        />
      )}
      <div className="tableau-onglets" role="tablist" aria-label="Colonnes">
        {COLONNES.map((c) => (
          <button key={c.statut} role="tab" aria-selected={colonne === c.statut} className={`tableau-onglet ${c.ton}`} onClick={() => setColonne(c.statut)}>
            {c.titre} <span className="tableau-compte">{parStatut(c.statut).length}</span>
          </button>
        ))}
      </div>
      <div className="tableau">
        {COLONNES.map((c) => {
          const liste = parStatut(c.statut);
          return (
            <div key={c.statut} className={`tableau-colonne ${c.ton}${colonne === c.statut ? ' active' : ''}`}>
              <h3 className="tableau-titre">
                <span className="tableau-pastille" aria-hidden />
                {c.titre}
                <span className="tableau-compte">{liste.length}</span>
              </h3>
              {liste.length ? (
                <ol className="tableau-cartes">
                  {liste.map((t) => (
                    <li key={t.id} className={cocher && t.statut === 'a_faire' ? 'avec-case' : undefined}>
                      {cocher && t.statut === 'a_faire' && (
                        <input
                          type="checkbox"
                          aria-label={`Traiter le ticket n°${t.id}`}
                          checked={coches.includes(t.id)}
                          onChange={(e) => setCoches(e.target.checked ? [...coches, t.id] : coches.filter((id) => id !== t.id))}
                        />
                      )}
                      <button className={`carte${choisi === t.id ? ' choisie' : ''}`} aria-pressed={choisi === t.id} onClick={() => setChoisi(choisi === t.id ? null : t.id)}>
                        <span className="carte-numero">n°{t.id}</span>
                        <strong className="carte-titre">{t.titre}</strong>
                        {t.statut === 'bloque' && t.question && <span className="carte-question">{t.question}</span>}
                        {t.statut !== 'bloque' && t.description && <span className="carte-extrait">{t.description.replace(/\*\*|`/g, '')}</span>}
                        {t.statut === 'en_cours' && <span className="carte-pied info">Claude Code y travaille</span>}
                        {t.pr_numero && <span className="carte-pied">PR n°{t.pr_numero}</span>}
                        {lireVerification(t) && (
                          <span className={`carte-verification ${lireVerification(t)!.ok ? 'ok' : 'bad'}`}>{lireVerification(t)!.ok ? 'Vérifié' : 'Vérification ratée'}</span>
                        )}
                      </button>
                    </li>
                  ))}
                </ol>
              ) : (
                <p className="tableau-vide">{c.vide}</p>
              )}
            </div>
          );
        })}
      </div>
      {ticket && <DetailTicket key={ticket.id} ticket={ticket} running={projet.running} onChange={onChange} onClose={() => setChoisi(null)} />}
    </section>
  );
}

type Mode = 'premier' | 'nombre' | 'coches' | 'tous';

/** Lancer le traitement : le premier ticket, les N premiers, ceux cochés, ou tous (jusqu'au seuil de l'abonnement). */
function Traitement({
  projet,
  coches,
  onCocher,
  onDone,
  onCancel,
}: {
  projet: DevProjetDetail;
  coches: number[];
  onCocher: (actif: boolean) => void;
  onDone: () => void;
  onCancel: () => void;
}) {
  const [mode, setMode] = useState<Mode>('premier');
  const [nombre, setNombre] = useState(3);
  const [lance, setLance] = useState<number>();
  const { busy, run, erreur } = useAction();
  const aFaire = projet.tickets.filter((t) => t.statut === 'a_faire');
  // Dans l'ordre de la colonne, pas dans l'ordre où ils ont été cochés.
  const choisis = aFaire.filter((t) => coches.includes(t.id)).map((t) => t.id);
  const choisir = (m: Mode) => {
    setMode(m);
    onCocher(m === 'coches');
  };
  const pret = mode !== 'coches' || choisis.length > 0;
  async function lancer() {
    const choix =
      mode === 'tous' ? ({ mode: 'tous' } as const) : mode === 'coches' ? ({ mode: 'liste', ids: choisis } as const) : ({ mode: 'nombre', nombre: mode === 'premier' ? 1 : nombre } as const);
    let runId: number | undefined;
    if (await run(async () => (runId = (await projetApi.traiter(projet.id, choix)).runId))) setLance(runId);
  }
  if (lance) {
    return (
      <div className="panel traitement">
        <p className="success-box">
          C’est parti : <a href={`#/runs/${lance}`}>exécution n°{lance}</a>. Le tableau se met à jour pendant le travail.
        </p>
        <div className="row">
          <button onClick={onDone}>Fermer</button>
        </div>
      </div>
    );
  }
  return (
    <div className="panel traitement">
      <fieldset className="traitement-choix">
        <legend>Traiter</legend>
        <label className={mode === 'premier' ? 'choisi' : undefined}>
          <input type="radio" name="traiter" checked={mode === 'premier'} onChange={() => choisir('premier')} />
          le premier ticket
        </label>
        <label className={mode === 'nombre' ? 'choisi' : undefined}>
          <input type="radio" name="traiter" checked={mode === 'nombre'} onChange={() => choisir('nombre')} />
          les
          <input
            type="number"
            min={1}
            max={50}
            value={nombre}
            onChange={(e) => setNombre(Math.max(1, Math.min(50, Number(e.target.value) || 1)))}
            onFocus={() => choisir('nombre')}
            aria-label="Nombre de tickets"
          />
          premiers
        </label>
        <label className={mode === 'coches' ? 'choisi' : undefined}>
          <input type="radio" name="traiter" checked={mode === 'coches'} onChange={() => choisir('coches')} />
          ceux que je coche{mode === 'coches' ? ` (${choisis.length})` : ''}
        </label>
        <label className={mode === 'tous' ? 'choisi' : undefined}>
          <input type="radio" name="traiter" checked={mode === 'tous'} onChange={() => choisir('tous')} />
          tous ({aFaire.length})
        </label>
      </fieldset>
      <p className="muted small">
        Dans l’ordre de « À faire ». Chaque ticket a sa branche, partie de la branche principale, et sa pull request. Hive s’arrête au seuil de
        l’abonnement, sur « Arrêter » ou après une erreur.
      </p>
      <ErrorBox message={erreur} />
      <div className="row">
        <button className="primary" disabled={busy || !pret} onClick={lancer}>
          <Icon name="play" /> Lancer
        </button>
        <button className="ghost" onClick={onCancel}>
          Annuler
        </button>
      </div>
    </div>
  );
}

function lireVerification(t: Ticket): Verification | null {
  try {
    return t.verification ? (JSON.parse(t.verification) as Verification) : null;
  } catch {
    return null;
  }
}

function ResultatVerification({ v }: { v: Verification }) {
  const resume = v.delai ? 'arrêtée au bout de 10 min' : v.ok ? `réussie en ${v.duree_s} s` : `échouée (code ${v.code ?? 'aucun'}, ${v.duree_s} s)`;
  return (
    <div className={`ticket-verification ${v.ok ? 'ok' : 'bad'}`}>
      <strong>Vérification {resume}</strong>
      <code>{v.commande}</code>
      {v.sortie && (
        <Fold summary="La fin de sa sortie" open={!v.ok}>
          <pre className="code">
            <code>{v.sortie.slice(-4000)}</code>
          </pre>
        </Fold>
      )}
    </div>
  );
}

function useAction() {
  const [busy, setBusy] = useState(false);
  const [erreur, setErreur] = useState<string>();
  async function run(action: () => Promise<unknown>): Promise<boolean> {
    setBusy(true);
    setErreur(undefined);
    try {
      await action();
      return true;
    } catch (e) {
      setErreur(e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      setBusy(false);
    }
  }
  return { busy, run, erreur };
}

function NouveauTicket({ projet, onDone }: { projet: string; onDone: (cree: boolean) => void }) {
  const [titre, setTitre] = useState('');
  const [description, setDescription] = useState('');
  const { busy, run, erreur } = useAction();
  return (
    <form
      className="panel form ticket-form"
      onSubmit={(e) => {
        e.preventDefault();
        void run(() => ticketApi.creer(projet, { titre, description })).then((ok) => ok && onDone(true));
      }}
    >
      <label className="field">
        <span>Titre</span>
        <input autoFocus value={titre} onChange={(e) => setTitre(e.target.value)} placeholder="Harmoniser les frais de port en Belgique" maxLength={200} required />
      </label>
      <label className="field">
        <span>Ce que Claude Code doit savoir (facultatif)</span>
        <textarea rows={4} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Le contexte, ce qui est attendu, ce qu’il ne faut pas toucher, comment vérifier." />
      </label>
      <ErrorBox message={erreur} />
      <div className="row">
        <button className="primary" disabled={busy || !titre.trim()}>
          Ajouter à « À faire »
        </button>
        <button type="button" className="ghost" onClick={() => onDone(false)}>
          Annuler
        </button>
      </div>
    </form>
  );
}

function DetailTicket({ ticket, running, onChange, onClose }: { ticket: Ticket; running: boolean; onChange: () => void; onClose: () => void }) {
  const [titre, setTitre] = useState(ticket.titre);
  const [description, setDescription] = useState(ticket.description);
  const [reponse, setReponse] = useState('');
  const [confirmer, setConfirmer] = useState(false);
  const { busy, run, erreur } = useAction();
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    ref.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, []);
  const enCours = ticket.statut === 'en_cours';
  const modifie = titre !== ticket.titre || description !== ticket.description;
  const agir = (action: () => Promise<unknown>, fermer = false) =>
    run(action).then((ok) => {
      if (ok) {
        onChange();
        if (fermer) onClose();
      }
    });

  return (
    <section ref={ref} className="panel ticket-detail" aria-label={`Ticket n°${ticket.id}`}>
      <div className="row between">
        <h3>
          Ticket n°{ticket.id} <span className="badge muted">{TITRE[ticket.statut]}</span>
        </h3>
        <button className="ghost" onClick={onClose} aria-label="Fermer">
          <Icon name="close" />
        </button>
      </div>

      {ticket.statut === 'bloque' && (
        <div className="ticket-question">
          <strong>{ticket.question?.startsWith('Erreur') ? 'Ce qui a bloqué' : 'La question de Claude Code'}</strong>
          <Markdown text={ticket.question ?? '(sans question)'} />
          <form
            className="row form-pair with-action"
            onSubmit={(e) => {
              e.preventDefault();
              void agir(() => ticketApi.repondre(ticket.id, reponse), true);
            }}
          >
            <label className="field">
              <span>Ta réponse (elle s’ajoute au ticket, qui repart en tête de « À faire »)</span>
              <textarea rows={2} value={reponse} onChange={(e) => setReponse(e.target.value)} />
            </label>
            <button className="primary" disabled={busy || !reponse.trim()}>
              Répondre
            </button>
          </form>
        </div>
      )}

      {ticket.bilan && (
        <div className="ticket-bilan">
          <strong>Ce que Claude Code a fait{ticket.run_id ? ' ' : ''}</strong>
          {ticket.run_id && (
            <a href={`#/runs/${ticket.run_id}`} className="small">
              exécution n°{ticket.run_id}
            </a>
          )}
          <Markdown text={ticket.bilan} />
        </div>
      )}
      {lireVerification(ticket) && <ResultatVerification v={lireVerification(ticket)!} />}
      {(ticket.pr_url || ticket.branche) && (
        <p className="small">
          {ticket.pr_url && (
            <a href={ticket.pr_url} target="_blank" rel="noreferrer">
              Pull request n°{ticket.pr_numero} <Icon name="external" size={13} />
            </a>
          )}
          {ticket.pr_url && ticket.branche ? ', branche ' : ticket.branche ? 'Branche ' : ''}
          {ticket.branche && <code>{ticket.branche}</code>}
        </p>
      )}

      <label className="field">
        <span>Titre</span>
        <input value={titre} onChange={(e) => setTitre(e.target.value)} disabled={enCours} maxLength={200} />
      </label>
      <label className="field">
        <span>Description</span>
        <textarea rows={6} value={description} onChange={(e) => setDescription(e.target.value)} disabled={enCours} />
      </label>
      <ErrorBox message={erreur} />
      {enCours ? (
        <p className="muted small">Claude Code travaille sur ce ticket : il se modifie à la fin du passage (ou en arrêtant l’exécution).</p>
      ) : (
        <div className="row ticket-actions">
          {modifie && (
            <button className="primary" disabled={busy || !titre.trim()} onClick={() => agir(() => ticketApi.modifier(ticket.id, { titre, description }))}>
              Enregistrer
            </button>
          )}
          <label className="ticket-deplacer">
            <span className="sr-only">Déplacer vers</span>
            <select
              value=""
              onChange={(e) => {
                const statut = e.target.value as StatutTicket;
                if (statut) void agir(() => ticketApi.deplacer(ticket.id, statut));
              }}
            >
              <option value="">Déplacer vers…</option>
              {COLONNES.filter((c) => c.statut !== 'en_cours' && c.statut !== ticket.statut).map((c) => (
                <option key={c.statut} value={c.statut}>
                  {c.titre}
                </option>
              ))}
            </select>
          </label>
          <button className="ghost" disabled={busy} onClick={() => agir(() => ticketApi.ordonner(ticket.id, 'haut'))} title="Monter dans la colonne">
            <Icon name="up" /> Monter
          </button>
          <button className="ghost" disabled={busy} onClick={() => agir(() => ticketApi.ordonner(ticket.id, 'bas'))} title="Descendre dans la colonne">
            <Icon name="down" /> Descendre
          </button>
          {confirmer ? (
            <button className="danger" disabled={busy} onClick={() => agir(() => ticketApi.supprimer(ticket.id), true)}>
              Supprimer le ticket
            </button>
          ) : (
            <button className="ghost" onClick={() => setConfirmer(true)}>
              Supprimer
            </button>
          )}
        </div>
      )}
      {running && !enCours && <p className="muted small">Claude Code travaille sur un autre ticket de ce projet.</p>}
    </section>
  );
}

// ---- Le dépôt

function Depot({ projet, onChange }: { projet: DevProjetDetail; onChange: () => void }) {
  const { vue } = projet;
  // Toutes les minutes : une pull request fusionnée fait passer son ticket « Fini ».
  const github = useData(() => (projet.depot ? projetApi.github(projet.id) : Promise.resolve({ branches: [], prs: [], disponible: false })), [projet.id], 60_000);
  const prDe = (branche: string): EtatPullRequest | undefined => github.data?.prs.find((pr) => pr.branche === branche);

  if (!vue.pret) {
    return <ErrorBox message="Pas d’espace de travail pour ce projet : reconnecte son dépôt depuis la page Développement." />;
  }
  return (
    <section aria-labelledby="depot-titre">
      <div className="row between dev-section-head">
        <h2 id="depot-titre">Dépôt</h2>
        {projet.depot && (
          <button className="ghost" onClick={() => github.reload()} title="Redemander à GitHub l’état des branches et des pull requests">
            Actualiser l’état GitHub
          </button>
        )}
      </div>

      <p className={`depot-etat ${vue.modifications === null ? 'info' : vue.modifications.length ? 'honey' : 'ok'}`}>
        {vue.modifications === null
          ? 'Claude Code travaille : l’état des fichiers sera lu à la fin.'
          : vue.modifications.length
            ? `${vue.modifications.length} modification${vue.modifications.length > 1 ? 's' : ''} non commitée${vue.modifications.length > 1 ? 's' : ''} : une exécution a été interrompue, la prochaine les rangera sur une branche à part.`
            : 'Propre : rien à commiter en dehors des branches.'}
      </p>
      {vue.modifications && vue.modifications.length > 0 && (
        <pre className="code depot-modifs">
          <code>{vue.modifications.slice(0, 30).join('\n')}</code>
        </pre>
      )}
      <ErrorBox message={github.error} />
      {projet.depot && github.data && !github.data.disponible && (
        <p className="muted small">Sans jeton GitHub (page Développement, Comptes), l’état des branches et des pull requests n’est pas connu.</p>
      )}

      <h3 className="depot-sous-titre">Branches de Hive</h3>
      {vue.branches.length ? (
        <div className="depot-liste" role="table" aria-label="Branches de Hive">
          {vue.branches.map((b) => (
            <BrancheRow
              key={b.nom}
              projet={projet}
              branche={b}
              publiee={github.data?.disponible ? github.data.branches.includes(b.nom) : null}
              pr={prDe(b.nom)}
              onPublished={() => {
                github.reload();
                onChange();
              }}
            />
          ))}
        </div>
      ) : (
        <p className="muted">Aucune branche de Hive pour l’instant.</p>
      )}

      <h3 className="depot-sous-titre">
        Derniers commits de <code>{vue.base ?? 'la branche principale'}</code>
      </h3>
      <ol className="depot-commits">
        {vue.commits.map((c) => (
          <li key={c.sha}>
            <span className="mono">{c.sha}</span>
            <span className="depot-commit-sujet">{c.sujet}</span>
            <span className="muted small" title={dateTime(c.date)}>
              {c.auteur}, {ago(c.date)}
            </span>
          </li>
        ))}
      </ol>
      {projet.depot && <p className="muted small">C’est la branche principale telle que Hive l’a récupérée à la dernière exécution.</p>}
    </section>
  );
}

const ETAT_PR: Record<EtatPullRequest['etat'], { label: string; tone: string }> = {
  ouverte: { label: 'PR ouverte', tone: 'honey' },
  fusionnee: { label: 'PR fusionnée', tone: 'ok' },
  fermee: { label: 'PR fermée', tone: 'muted' },
};

function BrancheRow({
  projet,
  branche,
  publiee,
  pr,
  onPublished,
}: {
  projet: DevProjetDetail;
  branche: { nom: string; date: string; sujet: string; commits: number };
  publiee: boolean | null;
  pr?: EtatPullRequest;
  onPublished: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string }>();
  async function publier() {
    setBusy(true);
    setMessage(undefined);
    try {
      const result = await projetApi.publier(projet.id, branche.nom);
      setMessage({ ok: true, text: `Publiée : pull request n°${result.number}` });
      onPublished();
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
    setBusy(false);
  }
  return (
    <div className="depot-branche" role="row">
      <span role="cell">
        <span className="mono">{branche.nom.replace(/^hive\//, '')}</span>
        <small className="muted">
          {branche.sujet}, {ago(branche.date)}
        </small>
      </span>
      <span role="cell" className="muted small">
        {branche.commits} commit{branche.commits > 1 ? 's' : ''}
      </span>
      <span role="cell" className="depot-branche-etat">
        {pr ? (
          <a className={`badge ${ETAT_PR[pr.etat].tone}`} href={pr.url} target="_blank" rel="noreferrer" title={pr.titre}>
            {ETAT_PR[pr.etat].label} n°{pr.numero}
          </a>
        ) : publiee ? (
          <span className="badge muted">Publiée, sans PR</span>
        ) : publiee === false && projet.depot ? (
          <button disabled={busy || projet.running} onClick={publier}>
            {busy ? 'Publication…' : 'Publier'}
          </button>
        ) : null}
      </span>
      {message && <p className={message.ok ? 'success-box depot-message' : 'error-box depot-message'}>{message.text}</p>}
    </div>
  );
}

