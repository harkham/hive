// Dépenses Claude : ce que chaque agent a coûté depuis le 1er du mois, face à son plafond (réglé dans les réglages de
// l'agent). On y arrive en cliquant sur le montant du mois, en bas du menu.
import { costsApi } from '../api';
import { ErrorBox, useData, usd } from '../lib';

export function CostsPage() {
  const { data, error } = useData(costsApi.month, []);
  const over = data?.agents.filter((a) => a.budget !== null && a.spent >= a.budget) ?? [];
  const near = data?.agents.filter((a) => a.budget !== null && a.spent >= a.budget * 0.8 && a.spent < a.budget) ?? [];
  const month = data && new Date(data.since).toLocaleDateString('fr-FR', { month: 'long' });
  const top = data?.agents[0];
  return (
    <>
      <header className="page-head hex-field">
        <div>
          <h1>Dépenses Claude</h1>
          {data && (
            <p className="lead">
              {usd(data.total)} depuis le 1er {month}
              {top && top.spent > 0 ? `, surtout ${top.name} (${usd(top.spent)})` : ''}.
            </p>
          )}
        </div>
      </header>
      <ErrorBox message={error} />
      {data && (
        <section className="panel">
          {over.length > 0 && <p className="bad-text">Plafond atteint : {over.map((a) => a.name).join(', ')}.</p>}
          {near.length > 0 && <p className="warn-text">Bientôt au plafond : {near.map((a) => a.name).join(', ')}.</p>}
          {data.agents.length === 0 ? (
            <p className="muted small">Aucune dépense ce mois-ci.</p>
          ) : (
            <ul className="cost-list">
              {data.agents.map((a) => {
                const ratio = a.budget ? Math.min(1, a.spent / a.budget) : null;
                return (
                  <li key={a.id}>
                    <a href={`#/agents/${a.id}/reglages`}>{a.name}</a>
                    <span className="cost-bar" aria-hidden>
                      {ratio !== null && <span className={ratio >= 1 ? 'bad' : ratio >= 0.8 ? 'honey' : ''} style={{ width: `${Math.max(ratio * 100, 2)}%` }} />}
                    </span>
                    <span className="cost-value">
                      {usd(a.spent)}
                      <span className="muted">{a.budget !== null ? ` sur ${usd(a.budget)}` : ', sans plafond'}</span>
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
          <p className="muted small">
            Estimé d’après les tokens et les recherches web de chaque exécution, aux tarifs de l’API Claude. Le plafond d’un agent se règle dans son
            onglet Réglages : au-delà, il ne travaille plus jusqu’au 1er du mois, et tu es prévenu.
          </p>
        </section>
      )}
    </>
  );
}
