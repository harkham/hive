// La page d'un projet de la section Développement, en trois onglets. Les tickets d'abord : ce que Claude Code doit
// faire, la raison d'être de la page. Puis le dépôt (branches de Hive, pull requests, derniers commits) et les
// réglages du projet, tous au même endroit : quand et comment Claude Code travaille (les réglages de son agent, repris
// de la page de l'agent), et ce que Hive fait ensuite. Un ticket, ou un nouveau ticket, s'ouvre dans un panneau à
// droite, par-dessus le tableau.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { api, projetApi, ticketApi, type DevProjetDetail, type EtatPullRequest, type ModePublication, type StatutTicket, type Ticket, type Verification } from '../api';
import { Markdown } from '../markdown';
import { ago, dateTime, ErrorBox, Fold, go, Icon, SettingRow, useData } from '../lib';
import { ModelRow, TaskRow, TriggerRow } from './Agent';

const ONGLETS = [
  ['tickets', 'Tickets'],
  ['depot', 'Dépôt'],
  ['reglages', 'Réglages'],
] as const;
type Onglet = (typeof ONGLETS)[number][0];

type Github = { branches: string[]; prs: EtatPullRequest[]; disponible: boolean };
const SANS_GITHUB: Github = { branches: [], prs: [], disponible: false };

/** Ce qui est ouvert dans le panneau : un ticket, un nouveau ticket, ou rien. */
type Ouvert = number | 'nouveau' | null;

export function DevProjetPage({ id, onglet: demande, models }: { id: string; onglet?: string; models: string[] }) {
  const { data: projet, error, reload } = useData(() => projetApi.projet(id), [id], 8000);
  const avecDepot = !!projet?.depot;
  // Toutes les minutes, quel que soit l'onglet : une pull request fusionnée fait passer son ticket « Fini ».
  const github = useData(() => (avecDepot ? projetApi.github(id) : Promise.resolve(SANS_GITHUB)), [id, avecDepot], 60_000);
  const onglet: Onglet = ONGLETS.some(([cle]) => cle === demande) ? (demande as Onglet) : 'tickets';
  const montrer = (cle: Onglet) => go(`/dev/${id}${cle === 'tickets' ? '' : `/${cle}`}`);
  const [ouvert, setOuvert] = useState<Ouvert>(null);
  const [traitement, setTraitement] = useState(false);
  // Ce qui demande ton geste : une question de Claude Code, un travail à relire.
  const attendent = projet?.tickets.filter((t) => t.statut === 'bloque' || t.statut === 'a_valider').length ?? 0;
  const enCours = projet?.tickets.find((t) => t.statut === 'en_cours');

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
              {projet.running && enCours ? (
                <>
                  Claude Code travaille sur le{' '}
                  <button
                    type="button"
                    className="link"
                    onClick={() => {
                      montrer('tickets');
                      setOuvert(enCours.id);
                    }}
                  >
                    ticket n°{enCours.id}
                  </button>
                  .
                </>
              ) : (
                <>
                  {projet.lastRun && (
                    <>
                      Dernière exécution{' '}
                      <a href={`#/runs/${projet.lastRun.id}`} title={dateTime(projet.lastRun.started_at)}>
                        {ago(projet.lastRun.started_at)}
                      </a>
                    </>
                  )}
                  {projet.nextRun && (
                    <span title={dateTime(projet.nextRun)}>
                      {projet.lastRun ? ', prochain passage' : 'Prochain passage'} {ago(projet.nextRun)}
                    </span>
                  )}
                  {(projet.lastRun || projet.nextRun) && '.'}
                </>
              )}
            </p>
          )}
        </div>
      </header>
      <ErrorBox message={error} />

      <div className="projet-onglets">
        <div className="tabs" role="tablist" aria-label="Le projet">
          {ONGLETS.map(([cle, label]) => (
            <button key={cle} role="tab" aria-selected={onglet === cle} className={onglet === cle ? 'active' : ''} onClick={() => montrer(cle)}>
              {label}
              {cle === 'tickets' && attendent > 0 && (
                <span className="projet-attente" title="Une question de Claude Code, ou un travail à relire">
                  {attendent}
                </span>
              )}
            </button>
          ))}
        </div>
        {onglet === 'tickets' && projet && (
          <div className="projet-actions">
            {!traitement && (
              <button
                disabled={projet.running || !projet.tickets.some((t) => t.statut === 'a_faire')}
                onClick={() => setTraitement(true)}
                title={projet.running ? 'Claude Code travaille déjà sur ce projet' : undefined}
              >
                <Icon name="play" /> Traiter…
              </button>
            )}
            <button className="primary" onClick={() => setOuvert('nouveau')}>
              <Icon name="plus" /> Nouveau ticket
            </button>
          </div>
        )}
      </div>

      {projet && onglet === 'tickets' && (
        <Tickets projet={projet} onChange={reload} ouvert={ouvert} onOuvrir={setOuvert} traitement={traitement} onTraitement={setTraitement} />
      )}
      {projet && onglet === 'depot' && <Depot projet={projet} github={github} onChange={reload} />}
      {projet && onglet === 'reglages' && <Reglages projet={projet} models={models} onChange={reload} />}
    </>
  );
}

// ---- Le panneau à droite (tout l'écran sur téléphone)

/**
 * Par-dessus la page : Échap, un clic à côté ou la croix le ferment, et le focus revient où il était. Avec une saisie
 * pas encore enregistrée (modifie), il demande d'abord : rien de ce que tu as tapé ne se perd sur un clic à côté.
 */
function Panneau({
  label,
  tete,
  pied,
  modifie = false,
  onClose,
  children,
}: {
  label: string;
  tete: ReactNode;
  pied?: ReactNode;
  modifie?: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLElement>(null);
  const [abandon, setAbandon] = useState(false);
  const fermer = useRef(onClose);
  fermer.current = onClose;
  const demander = useRef(() => undefined as void);
  demander.current = () => (modifie ? setAbandon(true) : onClose());
  useEffect(() => {
    if (!modifie) setAbandon(false);
  }, [modifie]);
  // Lu au premier rendu, avant qu'un champ du panneau ne prenne le focus : le bouton ou la carte qui l'a ouvert.
  const [avant] = useState(() => (document.activeElement instanceof HTMLElement ? document.activeElement : null));
  useEffect(() => {
    if (!ref.current?.contains(document.activeElement)) ref.current?.focus();
    const touche = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.isComposing) demander.current();
    };
    window.addEventListener('keydown', touche);
    return () => {
      window.removeEventListener('keydown', touche);
      avant?.focus();
    };
  }, [avant]);
  return (
    <>
      <div className="panneau-fond" onClick={() => demander.current()} aria-hidden />
      <aside ref={ref} className="panneau" role="dialog" aria-modal="true" aria-label={label} tabIndex={-1}>
        <header className="panneau-tete">
          {tete}
          <button className="ghost panneau-fermer" onClick={() => demander.current()} aria-label="Fermer">
            <Icon name="close" />
          </button>
        </header>
        <div className="panneau-corps">{children}</div>
        {abandon && (
          <div className="panneau-abandon" role="alert">
            <span>Ce que tu as tapé n’est pas enregistré.</span>
            <button className="danger" onClick={() => fermer.current()}>
              Abandonner
            </button>
            <button className="ghost" onClick={() => setAbandon(false)}>
              Continuer
            </button>
          </div>
        )}
        {pied && <footer className="panneau-pied">{pied}</footer>}
      </aside>
    </>
  );
}

// ---- Les réglages du projet : une ligne par réglage, ce qui compte en une phrase, qu'on déplie pour le changer.
// Dans l'ordre d'un passage : quand Claude Code travaille, sur quoi, comment, puis ce que Hive fait de son travail.

function Reglages({ projet, models, onChange }: { projet: DevProjetDetail; models: string[]; onChange: () => void }) {
  const { data: agent, error, reload } = useData(() => api.agent(projet.id), [projet.id]);
  const principale = projet.vue.principale ?? projet.depot?.defaultBranch ?? 'main';
  const mode = MODES.find((m) => m.mode === (projet.depot?.publication ?? 'pr'))!;
  // Un réglage de l'agent change aussi l'en-tête (le prochain passage) : les deux sont relus.
  const enregistre = () => {
    void reload();
    onChange();
  };
  // Le temps de lire l'agent, rien : la liste ne s'allonge pas par le haut. S'il ne se lit pas, les réglages du projet restent.
  if (!agent && !error) return null;
  return (
    <>
      <ErrorBox message={error} />
      <div className="source-list">
        {agent?.settings && (
          <>
            <TriggerRow agent={agent} onSaved={enregistre} projet />
            <TaskRow agent={agent} onSaved={enregistre} projet />
            <ModelRow agent={agent} models={models} onSaved={enregistre} />
          </>
        )}
        <SettingRow
          id="projet-advisor"
          state={projet.advisor ? 'ok' : 'neutre'}
          name="Advisor Fable"
          info={projet.advisor ? 'Activé : Claude Code le consulte quand il le juge utile' : 'Désactivé'}
        >
          <AdvisorProjet projet={projet} onChange={onChange} />
        </SettingRow>
        <SettingRow
          id="projet-verification"
          state={projet.verification ? 'ok' : 'neutre'}
          name="Vérification"
          info={projet.verification ?? 'Aucune : Claude Code vérifie seul, comme il peut'}
        >
          <VerificationProjet projet={projet} onChange={onChange} />
        </SettingRow>
        {projet.depot && (
          <SettingRow id="projet-fusion" state="neutre" name="Après chaque ticket" info={mode.titre.replace('main', principale)}>
            <ModeFusion projet={projet} onChange={onChange} />
          </SettingRow>
        )}
        {/* Le déploiement n'a de sens que si le travail arrive seul dans la branche principale (fusion automatique, push direct). */}
        {projet.depot && mode.mode !== 'pr' && (
          <SettingRow id="projet-deploiement" {...etatDeploiement(projet)} name="Déploiement">
            <DeploiementProjet projet={projet} onChange={onChange} />
          </SettingRow>
        )}
      </div>
      <p className="muted small projet-reglages-note">
        Pas de plafond en dollars : Claude Code travaille avec l’abonnement, jusqu’au seuil réglé dans{' '}
        <a href="#/dev">Développement</a>. Le nom, l’appel externe et la suppression du projet sont dans les{' '}
        <a href={`#/agents/${projet.id}/reglages`}>réglages de son agent</a>.
      </p>
    </>
  );
}

function VerificationProjet({ projet, onChange }: { projet: DevProjetDetail; onChange: () => void }) {
  const [commande, setCommande] = useState(projet.verification ?? '');
  const { busy, run, erreur } = useAction();
  const modifiee = commande.trim() !== (projet.verification ?? '');
  return (
    <>
      <form
        className="row form-pair with-action"
        onSubmit={(e) => {
          e.preventDefault();
          void run(() => projetApi.verification(projet.id, commande.trim() || null)).then((ok) => ok && onChange());
        }}
      >
        <label className="field">
          <span className="sr-only">Commande de vérification</span>
          <input className="mono" value={commande} onChange={(e) => setCommande(e.target.value)} placeholder="pnpm install --frozen-lockfile && pnpm typecheck && pnpm test" />
        </label>
        {modifiee && (
          <button className="primary" disabled={busy}>
            Enregistrer
          </button>
        )}
      </form>
      <p className="muted small">
        Une commande que Hive lance lui-même après chaque ticket : l’entrée fermée, avec <code>CI=true</code>, 10 minutes au plus. Le résultat va sur le
        ticket et dans la pull request ; ratée, pas de fusion automatique. Vide : aucune vérification (Claude Code vérifie seul, comme il peut).
      </p>
      <ErrorBox message={erreur} />
    </>
  );
}

function AdvisorProjet({ projet, onChange }: { projet: DevProjetDetail; onChange: () => void }) {
  const { busy, run, erreur } = useAction();
  return (
    <>
      <label className="switch">
        <input type="checkbox" checked={projet.advisor} disabled={busy} onChange={(e) => void run(() => projetApi.advisor(projet.id, e.target.checked)).then((ok) => ok && onChange())} />
        <span className="switch-track" aria-hidden />
        <span>Claude Code demande l’avis de Fable, un modèle plus fort</span>
      </label>
      <p className="muted small">
        Quand il le juge utile, en général avant de se lancer et avant de conclure ; le journal montre chaque consultation. Chacune relit toute la conversation : elle compte dans
        la semaine de l’abonnement, et le seuil s’atteint plus vite.
      </p>
      <ErrorBox message={erreur} />
    </>
  );
}

/** La ligne du déploiement, repliée : où et quoi, ou ce qui l'empêche (un serveur supprimé, ou qui demande ton accord). */
function etatDeploiement(projet: DevProjetDetail): { state: 'ok' | 'bad' | 'neutre'; info: string } {
  if (!projet.deploiement) return { state: 'neutre', info: 'Aucun' };
  const serveur = projet.serveurs.find((s) => s.id === projet.deploiement!.serveur);
  if (!serveur) return { state: 'bad', info: 'Son serveur n’existe plus : choisis-en un autre' };
  if (serveur.mode === 'accord') return { state: 'bad', info: `${serveur.name} demande ton accord pour chaque commande : pas de déploiement` };
  return { state: 'ok', info: `Sur ${serveur.name} : ${projet.deploiement.commande}` };
}

function DeploiementProjet({ projet, onChange }: { projet: DevProjetDetail; onChange: () => void }) {
  // Le serveur réglé, s'il existe encore ; sinon le premier (une fois enregistré, le réglage est réparé).
  const [serveur, setServeur] = useState(projet.serveurs.find((s) => s.id === projet.deploiement?.serveur)?.id ?? projet.serveurs[0]?.id);
  const [commande, setCommande] = useState(projet.deploiement?.commande ?? '');
  const { busy, run, erreur } = useAction();
  const principale = projet.vue.principale ?? projet.depot?.defaultBranch ?? 'main';
  const modifie = commande.trim() !== (projet.deploiement?.commande ?? '') || (commande.trim() !== '' && serveur !== projet.deploiement?.serveur);
  if (!projet.serveurs.length) {
    return (
      <p className="muted small">
        Ajoute d’abord le serveur où déployer, dans <a href="#/dev">Développement</a> (Serveurs) : Hive y lance la commande en SSH.
      </p>
    );
  }
  return (
    <>
      <form
        className="row form-pair with-action"
        onSubmit={(e) => {
          e.preventDefault();
          void run(() => projetApi.deploiement(projet.id, commande.trim() && serveur !== undefined ? { serveur, commande: commande.trim() } : null)).then((ok) => ok && onChange());
        }}
      >
        <label className="field deploiement-serveur">
          <span>Serveur</span>
          <select value={serveur} onChange={(e) => setServeur(Number(e.target.value))}>
            {projet.serveurs.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
                {s.mode === 'accord' ? ' (avec ton accord)' : ''}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Commande</span>
          <input className="mono" value={commande} onChange={(e) => setCommande(e.target.value)} placeholder="cd ~/mon-projet && ./deploy.sh" />
        </label>
        {modifie && (
          <button className="primary" disabled={busy}>
            Enregistrer
          </button>
        )}
      </form>
      <p className="muted small">
        Quand le travail arrive dans {principale} (pull request fusionnée par Hive, ou poussé directement), Hive lance cette commande en SSH sur le serveur, 15 minutes au plus :
        c’est elle qui récupère le code (<code>git pull</code>…) et le met en ligne. Le résultat va sur le ticket ; raté, une notification, et le ticket reste fini. Pas de
        déploiement pour une pull request que tu fusionnes toi-même, ni sur un serveur « avec ton accord ». Vide : aucun déploiement.
      </p>
      {!projet.verification && <p className="muted small">Aucune vérification n’est réglée : du code que personne n’a testé partira en ligne.</p>}
      <ErrorBox message={erreur} />
    </>
  );
}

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
    <div className="mode-fusion">
      <fieldset>
        <legend className="sr-only">Après chaque ticket</legend>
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
    </div>
  );
}

/** Ce que Hive fait de chaque ticket, en une phrase : rappelé au moment de lancer le traitement. */
function ensuite(projet: DevProjetDetail): string {
  const principale = projet.vue.principale ?? projet.depot?.defaultBranch ?? 'main';
  const publication = !projet.depot
    ? 'gardé sur sa branche'
    : { pr: 'publié en pull request à relire', fusion: 'fusionné automatiquement', main: `poussé directement sur ${principale}` }[projet.depot.publication ?? 'pr'];
  const deploye = projet.depot?.publication && projet.depot.publication !== 'pr' && projet.deploiement ? ' et déployé' : '';
  return projet.verification ? `Chaque ticket est vérifié par Hive, puis ${publication}${deploye}.` : `Chaque ticket est ${publication}${deploye}, sans vérification par Hive.`;
}

// ---- Les tickets

const COLONNES: Array<{ statut: StatutTicket; titre: string; ton: string; vide: string }> = [
  { statut: 'a_faire', titre: 'À faire', ton: 'neutre', vide: 'Ajoute un ticket : un titre, et ce que Claude Code doit savoir.' },
  { statut: 'en_cours', titre: 'En cours', ton: 'info', vide: 'Personne n’y travaille en ce moment.' },
  { statut: 'bloque', titre: 'Bloqué', ton: 'honey', vide: 'Aucune question en attente.' },
  { statut: 'a_valider', titre: 'À valider', ton: 'write', vide: 'Rien à relire.' },
  { statut: 'fini', titre: 'Fini', ton: 'ok', vide: 'Rien de fini pour l’instant.' },
];

function Tickets({
  projet,
  onChange,
  ouvert,
  onOuvrir,
  traitement,
  onTraitement,
}: {
  projet: DevProjetDetail;
  onChange: () => void;
  ouvert: Ouvert;
  onOuvrir: (ouvert: Ouvert) => void;
  traitement: boolean;
  onTraitement: (actif: boolean) => void;
}) {
  // Les tickets cochés, pour « ceux que je coche ».
  const [coches, setCoches] = useState<number[]>([]);
  const [cocher, setCocher] = useState(false);
  // Sur téléphone, une colonne à la fois.
  const [colonne, setColonne] = useState<StatutTicket>('a_faire');
  const ticket = typeof ouvert === 'number' ? (projet.tickets.find((t) => t.id === ouvert) ?? null) : null;
  const parStatut = (statut: StatutTicket) => projet.tickets.filter((t) => t.statut === statut);
  const fermerTraitement = () => {
    onTraitement(false);
    setCocher(false);
    setCoches([]);
  };

  return (
    <section aria-labelledby="tickets-titre">
      <h2 id="tickets-titre" className="sr-only">
        Tickets
      </h2>
      {traitement && (
        <Traitement
          projet={projet}
          coches={coches}
          onCocher={setCocher}
          onDone={() => {
            fermerTraitement();
            onChange();
          }}
          onCancel={fermerTraitement}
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
                      <button className={`carte${ouvert === t.id ? ' choisie' : ''}`} aria-pressed={ouvert === t.id} onClick={() => onOuvrir(t.id)}>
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
      {ticket && <DetailTicket key={ticket.id} ticket={ticket} running={projet.running} onChange={onChange} onClose={() => onOuvrir(null)} />}
      {ouvert === 'nouveau' && (
        <NouveauTicket
          projet={projet.id}
          onDone={(cree) => {
            onOuvrir(null);
            if (cree) onChange();
          }}
        />
      )}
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
        Dans l’ordre de « À faire », chacun sur sa branche. {ensuite(projet)} <a href={`#/dev/${projet.id}/reglages`}>Réglages du projet</a>. Hive
        s’arrête au seuil de l’abonnement, sur « Arrêter » ou après une erreur.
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
    <Panneau
      label="Nouveau ticket"
      tete={<strong className="panneau-nom">Nouveau ticket</strong>}
      modifie={titre.trim() !== '' || description.trim() !== ''}
      onClose={() => onDone(false)}
      pied={
        <>
          <button className="primary" form="nouveau-ticket" disabled={busy || !titre.trim()}>
            Ajouter à « À faire »
          </button>
          <button type="button" className="ghost" onClick={() => onDone(false)}>
            Annuler
          </button>
        </>
      }
    >
      <form
        id="nouveau-ticket"
        className="panneau-formulaire"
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
          <textarea rows={10} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Le contexte, ce qui est attendu, ce qu’il ne faut pas toucher, comment vérifier." />
        </label>
        <ErrorBox message={erreur} />
      </form>
    </Panneau>
  );
}

function DetailTicket({ ticket, running, onChange, onClose }: { ticket: Ticket; running: boolean; onChange: () => void; onClose: () => void }) {
  const [titre, setTitre] = useState(ticket.titre);
  const [description, setDescription] = useState(ticket.description);
  const [reponse, setReponse] = useState('');
  const [confirmer, setConfirmer] = useState(false);
  const { busy, run, erreur } = useAction();
  const enCours = ticket.statut === 'en_cours';
  const modifie = titre !== ticket.titre || description !== ticket.description;
  const colonne = COLONNES.find((c) => c.statut === ticket.statut)!;
  const verification = lireVerification(ticket);
  // Le titre sur autant de lignes qu'il lui faut : un long titre se lit en entier.
  const titreRef = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const champ = titreRef.current;
    if (!champ) return;
    champ.style.height = 'auto';
    champ.style.height = `${champ.scrollHeight}px`;
  }, [titre]);
  const agir = (action: () => Promise<unknown>, fermer = false) =>
    run(action).then((ok) => {
      if (ok) {
        onChange();
        if (fermer) onClose();
      }
    });

  return (
    <Panneau
      label={`Ticket n°${ticket.id}`}
      tete={
        <>
          <span className="panneau-nom">Ticket n°{ticket.id}</span>
          <span className={`badge ${colonne.ton === 'neutre' ? 'muted' : colonne.ton}`}>{colonne.titre}</span>
        </>
      }
      modifie={modifie || reponse.trim() !== ''}
      onClose={onClose}
      pied={
        enCours ? undefined : (
          <>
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
            <button className="ghost" disabled={busy} onClick={() => agir(() => ticketApi.ordonner(ticket.id, 'haut'))} title="Monter dans la colonne" aria-label="Monter dans la colonne">
              <Icon name="up" />
            </button>
            <button className="ghost" disabled={busy} onClick={() => agir(() => ticketApi.ordonner(ticket.id, 'bas'))} title="Descendre dans la colonne" aria-label="Descendre dans la colonne">
              <Icon name="down" />
            </button>
            {confirmer ? (
              <button className="danger panneau-pied-fin" disabled={busy} onClick={() => agir(() => ticketApi.supprimer(ticket.id), true)}>
                Supprimer le ticket
              </button>
            ) : (
              <button className="ghost panneau-pied-fin" onClick={() => setConfirmer(true)}>
                Supprimer
              </button>
            )}
          </>
        )
      }
    >
      <textarea
        ref={titreRef}
        className="panneau-titre"
        aria-label="Titre"
        rows={1}
        value={titre}
        onChange={(e) => setTitre(e.target.value.replace(/\n/g, ' '))}
        onKeyDown={(e) => e.key === 'Enter' && e.preventDefault()}
        disabled={enCours}
        maxLength={200}
      />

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
      {verification && <ResultatVerification v={verification} />}
      {(ticket.pr_url || ticket.branche) && (
        <div className="ticket-liens">
          {ticket.pr_url && (
            // À valider, la relire est ce qu'il reste à faire : le bouton principal.
            <a className={`button${ticket.statut === 'a_valider' ? ' primary' : ''}`} href={ticket.pr_url} target="_blank" rel="noreferrer">
              Ouvrir la pull request n°{ticket.pr_numero} <Icon name="external" size={14} />
            </a>
          )}
          {ticket.branche && (
            <span className="muted small">
              Branche <code>{ticket.branche}</code>
            </span>
          )}
        </div>
      )}

      <label className="field">
        <span>Description</span>
        <textarea rows={8} value={description} onChange={(e) => setDescription(e.target.value)} disabled={enCours} />
      </label>
      <ErrorBox message={erreur} />
      {enCours && <p className="muted small">Claude Code travaille sur ce ticket : il se modifie à la fin du passage (ou en arrêtant l’exécution).</p>}
      {running && !enCours && <p className="muted small">Claude Code travaille sur un autre ticket de ce projet.</p>}
    </Panneau>
  );
}

// ---- Le dépôt

function Depot({ projet, github, onChange }: { projet: DevProjetDetail; github: { data?: Github; error?: string; reload: () => Promise<void> }; onChange: () => void }) {
  const { vue } = projet;
  const prDe = (branche: string): EtatPullRequest | undefined => github.data?.prs.find((pr) => pr.branche === branche);

  if (!vue.pret) {
    return <ErrorBox message="Pas d’espace de travail pour ce projet : reconnecte son dépôt depuis la page Développement." />;
  }
  return (
    <section aria-label="Dépôt">
      <div className="depot-tete">
        <p className={`depot-etat ${vue.modifications === null ? 'info' : vue.modifications.length ? 'honey' : 'ok'}`}>
          {vue.modifications === null
            ? 'Claude Code travaille : l’état des fichiers sera lu à la fin.'
            : vue.modifications.length
              ? `${vue.modifications.length} modification${vue.modifications.length > 1 ? 's' : ''} non commitée${vue.modifications.length > 1 ? 's' : ''} : une exécution a été interrompue, la prochaine les rangera sur une branche à part.`
              : 'Propre : rien à commiter en dehors des branches.'}
        </p>
        {projet.depot && (
          <button className="ghost" onClick={() => github.reload()} title="Redemander à GitHub l’état des branches et des pull requests">
            Actualiser l’état GitHub
          </button>
        )}
      </div>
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
                void github.reload();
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

