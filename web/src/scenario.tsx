// Ce que partagent l'éditeur d'un scénario, son graphe et la page d'une exécution : les règles du graphe (les mêmes que
// src/core/scenario-graph.ts), le placement automatique, l'alvéole numérotée d'une étape et l'éditeur d'un lien.
import { END, type AgentSummary, type ScenarioLink, type ScenarioStep, type StepState, type StepStatus } from './api';
import { Icon } from './lib';

export const isQuestion = (step: ScenarioStep) => step.kind === 'demander';

/** « Lettres », « Demander ». */
export function stepName(step: ScenarioStep, agents: AgentSummary[] | undefined): string {
  if (isQuestion(step)) return 'Demander';
  if (!step.agent) return 'Étape sans agent';
  return agents?.find((a) => a.id === step.agent)?.name ?? `${step.agent} (introuvable)`;
}

/** Un id libre pour une nouvelle étape (e1, e2…). */
export function newStepId(steps: ScenarioStep[]): string {
  const taken = new Set(steps.map((s) => s.id));
  for (let n = steps.length + 1; ; n++) if (!taken.has(`e${n}`)) return `e${n}`;
}

/** Les retours : les liens vers une étape en cours d'exploration (parcours dans l'ordre de la liste), comme le serveur. */
export function backLinks(steps: ScenarioStep[], links: ScenarioLink[]): Set<ScenarioLink> {
  const ids = new Set(steps.map((s) => s.id));
  const back = new Set<ScenarioLink>();
  const color = new Map<string, 'gris' | 'noir'>();
  const visit = (id: string) => {
    color.set(id, 'gris');
    for (const link of links.filter((l) => l.from === id && ids.has(l.to))) {
      const c = color.get(link.to);
      if (c === 'gris') back.add(link);
      else if (!c) visit(link.to);
    }
    color.set(id, 'noir');
  };
  for (const step of steps) if (!color.has(step.id)) visit(step.id);
  return back;
}

/** Les étapes sans lien entrant (hors retours) : elles démarrent le scénario. */
export function entrySteps(steps: ScenarioStep[], links: ScenarioLink[]): Set<string> {
  const back = backLinks(steps, links);
  const reached = new Set(links.filter((l) => !back.has(l)).map((l) => l.to));
  return new Set(steps.filter((s) => !reached.has(s.id)).map((s) => s.id));
}

/** La chaîne simple (chaque étape vers la suivante, rien d'autre) : celle d'un scénario d'avant les liens. */
export const chainOf = (steps: ScenarioStep[]): ScenarioLink[] => steps.slice(1).map((s, i) => ({ from: steps[i]!.id, to: s.id, when: 'termine' }));
export const isChain = (steps: ScenarioStep[], links: ScenarioLink[]) => JSON.stringify(links) === JSON.stringify(chainOf(steps));

export const NODE_W = 200;
export const NODE_H = 64;
const GAP_X = 40;
const GAP_Y = 84;

/**
 * Le placement automatique, de haut en bas : une rangée par rang (la plus longue suite de liens depuis le début), les
 * étapes d'un même rang côte à côte, centrées. Lisible aussi sur un téléphone, où la largeur manque.
 */
export function autoLayout(steps: ScenarioStep[], links: ScenarioLink[]): Map<string, { x: number; y: number }> {
  const back = backLinks(steps, links);
  const forward = links.filter((l) => !back.has(l) && l.to !== END);
  const rank = new Map<string, number>(steps.map((s) => [s.id, 0]));
  // Sans les retours, le graphe n'a pas de cycle : autant de passes que d'étapes suffisent.
  for (let pass = 0; pass < steps.length; pass++) {
    for (const link of forward) rank.set(link.to, Math.max(rank.get(link.to) ?? 0, (rank.get(link.from) ?? 0) + 1));
  }
  const byRank = new Map<number, string[]>();
  for (const step of steps) byRank.set(rank.get(step.id)!, [...(byRank.get(rank.get(step.id)!) ?? []), step.id]);
  const positions = new Map<string, { x: number; y: number }>();
  for (const [r, ids] of byRank) {
    ids.forEach((id, i) => positions.set(id, { x: (i - (ids.length - 1) / 2) * (NODE_W + GAP_X), y: r * (NODE_H + GAP_Y) }));
  }
  return positions;
}

/** Une étape : son numéro dans une alvéole, dont la couleur dit son état. */
export type MarkerState = 'todo' | 'ready' | 'running' | 'done' | 'failed' | 'skipped';
export function StepMarker({ n, state = 'todo' }: { n: number | string; state?: MarkerState }) {
  return (
    <svg className={`step-marker ${state}`} width="32" height="32" viewBox="0 0 32 32" aria-hidden>
      <path d="M16 2.5 27.7 9.25v13.5L16 29.5 4.3 22.75V9.25z" />
      <text x="16" y="16" dominantBaseline="central" textAnchor="middle">
        {n}
      </text>
    </svg>
  );
}

/** L'état d'une étape dans une exécution, en alvéole et en mots. */
export function stepLook(status: StepStatus, scenarioRunning: boolean): { marker: MarkerState; label: string; tone: string } {
  switch (status) {
    case 'en_cours':
      // Un redémarrage a coupé l'exécution : l'étape n'est plus en cours.
      return scenarioRunning ? { marker: 'running', label: 'En cours', tone: 'info' } : { marker: 'failed', label: 'Interrompue', tone: 'warn' };
    case 'termine':
      return { marker: 'done', label: 'Terminé', tone: 'ok' };
    case 'erreur':
      return { marker: 'failed', label: 'Erreur', tone: 'bad' };
    case 'annule':
      return { marker: 'failed', label: 'Arrêté', tone: 'muted' };
    case 'ignoree':
      return { marker: 'skipped', label: 'Ignorée', tone: 'muted' };
    default:
      return scenarioRunning ? { marker: 'todo', label: 'À venir', tone: 'muted' } : { marker: 'skipped', label: 'Pas lancée', tone: 'muted' };
  }
}

/** Le lien a-t-il été suivi, d'après l'état de son étape de départ (mêmes règles que le serveur) ? */
export function wasTaken(link: ScenarioLink, links: ScenarioLink[], states: Record<string, StepState>): boolean {
  const source = states[link.from];
  if (!source) return false;
  if (source.status === 'erreur') return link.when === 'erreur' || link.when === 'toujours';
  if (source.status !== 'termine') return false;
  if (link.when === 'toujours') return true;
  if (link.when === 'erreur') return false;
  const same = (a?: string | null, b?: string | null) => !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();
  if (link.when === 'choix') return same(link.choice, source.choice);
  const hasChoices = links.some((l) => l.from === link.from && l.when === 'choix');
  return !hasChoices || !source.choice;
}

/** Ce que dit un lien, en quelques mots (graphe, liste). */
export function linkText(link: ScenarioLink, from: ScenarioStep | undefined, back: boolean): string {
  const base =
    link.when === 'choix'
      ? `« ${link.choice ?? ''} »`
      : link.when === 'erreur'
        ? from && isQuestion(from)
          ? 'sans réponse'
          : 'si échec'
        : link.when === 'toujours'
          ? 'dans tous les cas'
          : from && isQuestion(from)
            ? 'autre réponse'
            : '';
  return back ? `${base ? `${base}, ` : ''}retour ×${link.max ?? 1}` : base;
}

const CONDITIONS = (question: boolean): Array<[ScenarioLink['when'], string]> =>
  question
    ? [
        ['choix', 'Si tu réponds…'],
        ['termine', 'Autre réponse'],
        ['erreur', 'Sans réponse à temps'],
        ['toujours', 'Dans tous les cas'],
      ]
    : [
        ['termine', 'Si elle réussit'],
        ['choix', 'Si l’agent choisit…'],
        ['erreur', 'Si elle échoue'],
        ['toujours', 'Dans tous les cas'],
      ];

/** L'éditeur d'un lien : la condition (et le nom de la sortie), la destination, le nombre de tours d'un retour. */
export function LinkFields({
  link,
  from,
  steps,
  agents,
  back,
  onChange,
  onRemove,
}: {
  link: ScenarioLink;
  from: ScenarioStep;
  steps: ScenarioStep[];
  agents: AgentSummary[] | undefined;
  back: boolean;
  onChange: (link: ScenarioLink) => void;
  onRemove: () => void;
}) {
  const question = isQuestion(from);
  return (
    <div className="link-row">
      <select
        value={link.when}
        onChange={(e) => {
          const when = e.target.value as ScenarioLink['when'];
          onChange({ ...link, when, choice: when === 'choix' ? (link.choice ?? '') : undefined });
        }}
        aria-label="Quand suivre ce lien"
      >
        {CONDITIONS(question).map(([value, text]) => (
          <option key={value} value={value}>
            {text}
          </option>
        ))}
      </select>
      {link.when === 'choix' && (
        <input
          className="link-choice"
          value={link.choice ?? ''}
          maxLength={60}
          onChange={(e) => onChange({ ...link, choice: e.target.value })}
          placeholder={question ? 'ex. Envoyer' : 'ex. Des offres'}
          aria-label="Nom de la sortie"
        />
      )}
      <span className="link-arrow" aria-hidden>
        →
      </span>
      <select value={link.to} onChange={(e) => onChange({ ...link, to: e.target.value })} aria-label="Aller à">
        {steps.map((s, i) => (
          <option key={s.id} value={s.id}>
            Étape {i + 1} · {stepName(s, agents)}
          </option>
        ))}
        <option value={END}>Fin du scénario</option>
      </select>
      {back && (
        <label className="link-max" title="Un lien vers une étape déjà passée : une boucle, limitée en tours">
          <span>retour, tours max</span>
          <input type="number" min={1} max={10} value={link.max ?? 2} onChange={(e) => onChange({ ...link, max: Number(e.target.value) || 1 })} />
        </label>
      )}
      <button type="button" className="ghost icon-only" onClick={onRemove} aria-label="Retirer ce lien">
        <Icon name="close" size={16} />
      </button>
    </div>
  );
}
