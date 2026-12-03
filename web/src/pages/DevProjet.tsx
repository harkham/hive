// La page d'un projet de la section Développement : son tableau de tickets (ce que Claude Code doit faire) et la vue
// de son dépôt (branches de Hive, pull requests, derniers commits, modifications non commitées).
import { useState } from 'react';
import { projetApi, type DevProjetDetail, type EtatPullRequest } from '../api';
import { ago, dateTime, ErrorBox, Icon, useData } from '../lib';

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
      {projet && <Depot projet={projet} onChange={reload} />}
    </>
  );
}

// ---- Le dépôt

function Depot({ projet, onChange }: { projet: DevProjetDetail; onChange: () => void }) {
  const { vue } = projet;
  const github = useData(() => (projet.depot ? projetApi.github(projet.id) : Promise.resolve({ branches: [], prs: [] })), [projet.id]);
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

      <h3 className="depot-sous-titre">Branches de Hive</h3>
      {vue.branches.length ? (
        <div className="depot-liste" role="table" aria-label="Branches de Hive">
          {vue.branches.map((b) => (
            <BrancheRow
              key={b.nom}
              projet={projet}
              branche={b}
              publiee={github.data ? github.data.branches.includes(b.nom) : null}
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

