// La forme d'un scénario : ses étapes, les liens entre elles, et les règles qui disent quelle étape lancer ensuite.
// Des fonctions pures (ni base ni agent) : le moteur (scenarios.ts) les appelle, les tests aussi.
//
// Un lien va d'une étape à une autre, et dit quand le suivre : l'étape a réussi (termine), échoué (erreur), dans les
// deux cas (toujours), ou l'agent (ou toi, pour une étape « Demander ») a choisi cette sortie (choix). Sans liens, les
// étapes s'enchaînent dans l'ordre de la liste (les scénarios d'avant les liens). Un lien vers une étape déjà passée est
// un retour (une boucle), avec un nombre de tours maximum.
//
// Règles du moteur :
// - un lien est résolu quand son étape de départ est finie (ou ignorée), pris quand il est résolu et que sa condition
//   est remplie ;
// - une étape est prête quand tous ses liens entrants (hors retours) sont résolus et qu'au moins un est pris ; ignorée
//   quand tous sont résolus et qu'aucun n'est pris (ce qui ignore à son tour ce qui ne dépend que d'elle) ;
// - une étape sans lien entrant (hors retours) démarre le scénario ; plusieurs démarrent en même temps ;
// - quand une étape propose des sorties « choix », son lien « termine » est la suite par défaut : pris seulement si
//   aucun choix ne correspond.

export type StepKind = 'agent' | 'demander';

export interface ScenarioStep {
  /** Stable : les exécutions de l'étape et les liens la désignent. */
  id: string;
  /** agent (par défaut) : un agent fait l'étape. demander : tu réponds à une question. */
  kind?: StepKind;
  /** L'agent de l'étape ('' pour une étape « Demander »). */
  agent: string;
  /** Sa consigne (vide : la tâche habituelle de l'agent) ; la question, pour une étape « Demander ». */
  task: string;
  /** Pour chaque : l'étape tourne une fois par élément de la liste donnée par l'étape d'avant. */
  forEach?: boolean;
  /** Ses actions « avec ton accord » (un mail…) : le scénario attend tes décisions avant de continuer. */
  waitApprovals?: boolean;
  /** Ses mails : avec ton accord ou envoyés directement, pour cette étape (absent : le réglage de l'agent). */
  mailValidation?: 'avec_accord' | 'direct';
  /** Sa place dans l'éditeur graphique (facultative : placement automatique sinon). */
  position?: { x: number; y: number };
}

export type LinkWhen = 'termine' | 'erreur' | 'toujours' | 'choix';

/** La fin du scénario, comme destination d'un lien (« Rien de nouveau → fin ») : pas un id d'étape possible. */
export const END = '#fin';

export interface ScenarioLink {
  from: string;
  /** Une étape, ou END. */
  to: string;
  when: LinkWhen;
  /** Le nom de la sortie, pour un lien « choix ». */
  choice?: string;
  /** Pour un retour (lien vers une étape déjà passée) : le nombre de tours maximum. */
  max?: number;
}

export interface ScenarioDefinition {
  steps: ScenarioStep[];
  /** Absent : les étapes s'enchaînent dans l'ordre de la liste. */
  links?: ScenarioLink[];
}

export const MAX_STEPS = 20;
export const MAX_CHOICES = 6;
export const MAX_LOOPS = 10;

/** Les liens du scénario : ceux qu'il donne, ou la suite de la liste. */
export function linksOf(def: ScenarioDefinition): ScenarioLink[] {
  if (def.links) return def.links;
  return def.steps.slice(1).map((step, i) => ({ from: def.steps[i]!.id, to: step.id, when: 'termine' as const }));
}

export interface Graph {
  steps: ScenarioStep[];
  links: ScenarioLink[];
  byId: Map<string, ScenarioStep>;
  /** Les retours (liens vers une étape déjà passée) : ils ne comptent pas dans l'attente d'une étape. */
  back: Set<ScenarioLink>;
  /** Les liens entrants de chaque étape, hors retours. */
  incoming: Map<string, ScenarioLink[]>;
  /** Tous les liens sortants de chaque étape (retours compris). */
  outgoing: Map<string, ScenarioLink[]>;
}

/**
 * Classe les liens : un retour est un lien vers une étape en cours d'exploration (parcours en profondeur, dans l'ordre
 * de la liste). Ce qui reste, sans les retours, n'a plus de cycle.
 */
export function buildGraph(def: ScenarioDefinition): Graph {
  const links = linksOf(def);
  const byId = new Map(def.steps.map((s) => [s.id, s]));
  const outgoing = new Map<string, ScenarioLink[]>(def.steps.map((s) => [s.id, []]));
  for (const link of links) outgoing.get(link.from)?.push(link);
  const back = new Set<ScenarioLink>();
  const color = new Map<string, 'gris' | 'noir'>();
  const visit = (id: string) => {
    color.set(id, 'gris');
    for (const link of outgoing.get(id) ?? []) {
      if (!byId.has(link.to)) continue;
      const c = color.get(link.to);
      if (c === 'gris') back.add(link);
      else if (!c) visit(link.to);
    }
    color.set(id, 'noir');
  };
  for (const step of def.steps) if (!color.has(step.id)) visit(step.id);
  const incoming = new Map<string, ScenarioLink[]>(def.steps.map((s) => [s.id, []]));
  for (const link of links) if (!back.has(link)) incoming.get(link.to)?.push(link);
  return { steps: def.steps, links, byId, back, incoming, outgoing };
}

const numberOf = (graph: Graph, id: string) => graph.steps.findIndex((s) => s.id === id) + 1;

/** Vérifie un scénario avant de l'enregistrer : le message de la première erreur, ou null. */
export function validateDefinition(def: ScenarioDefinition, agentExists: (id: string) => boolean): string | null {
  if (def.steps.length === 0) return 'Ajoute au moins une étape.';
  if (def.steps.length > MAX_STEPS) return `${MAX_STEPS} étapes au plus.`;
  const ids = new Set(def.steps.map((s) => s.id));
  if (ids.size !== def.steps.length) return 'Deux étapes ont le même id.';
  const graph = buildGraph(def);
  const n = (id: string) => numberOf(graph, id);
  for (const step of def.steps) {
    const kind = step.kind ?? 'agent';
    if (kind === 'agent') {
      if (!step.agent) return `Choisis un agent pour l’étape ${n(step.id)}.`;
      if (!agentExists(step.agent)) return `Agent inconnu : ${step.agent}`;
    } else if (!step.task.trim()) return `L’étape ${n(step.id)} (Demander) a besoin d’une question.`;
    else if (step.task.length > 500) return `La question de l’étape ${n(step.id)} est trop longue (500 caractères au plus : elle part en notification).`;
  }
  const seen = new Set<string>();
  for (const link of graph.links) {
    if (!ids.has(link.from) || (!ids.has(link.to) && link.to !== END)) return `Lien vers une étape inconnue : ${ids.has(link.from) ? link.to : link.from}.`;
    if (link.when === 'choix' && !link.choice?.trim()) return `Une sortie de l’étape ${n(link.from)} n’a pas de nom.`;
    const key = `${link.from}>${link.to}>${link.when}>${link.choice?.trim().toLowerCase() ?? ''}`;
    if (seen.has(key)) return `Le lien de l’étape ${n(link.from)} vers l’étape ${n(link.to)} est en double.`;
    seen.add(key);
    if (graph.back.has(link) && !(Number.isInteger(link.max) && link.max! >= 1 && link.max! <= MAX_LOOPS)) {
      return `Le retour de l’étape ${n(link.from)} vers l’étape ${n(link.to)} a besoin d’un nombre de tours maximum (1 à ${MAX_LOOPS}).`;
    }
  }
  for (const step of def.steps) {
    const choices = choicesOf(graph, step.id);
    if (choices.length > MAX_CHOICES) return `L’étape ${n(step.id)} propose plus de ${MAX_CHOICES} sorties.`;
    const hasInput = graph.incoming.get(step.id)!.length > 0;
    if ((step.kind ?? 'agent') === 'demander' && !hasInput) return `L’étape ${n(step.id)} (Demander) doit suivre une autre étape : c’est sur son résultat que tu décides.`;
    if (step.forEach) {
      if ((step.kind ?? 'agent') !== 'agent') return `L’étape ${n(step.id)} : « pour chaque » demande un agent.`;
      if (!hasInput) return `L’étape ${n(step.id)} (pour chaque) doit suivre une étape qui lui donne la liste.`;
      if (choices.length > 0) return `L’étape ${n(step.id)} (pour chaque) ne peut pas choisir sa suite.`;
      for (const link of graph.incoming.get(step.id)!) {
        if ((graph.byId.get(link.from)!.kind ?? 'agent') !== 'agent') return `L’étape ${n(step.id)} (pour chaque) doit suivre un agent, qui lui donne la liste.`;
      }
    }
  }
  return null;
}

/** Les sorties nommées d'une étape (liens « choix »), dans l'ordre, sans doublon. */
export function choicesOf(graph: Graph, stepId: string): string[] {
  const names: string[] = [];
  for (const link of graph.outgoing.get(stepId) ?? []) {
    const name = link.choice?.trim();
    if (link.when === 'choix' && name && !names.some((c) => same(c, name))) names.push(name);
  }
  return names;
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Retrouve la sortie qui correspond à un choix (ou à une réponse tapée librement), en ignorant casse et espaces. */
export function matchChoice(graph: Graph, stepId: string, answer: string | null): string | null {
  if (answer === null) return null;
  return choicesOf(graph, stepId).find((c) => same(c, answer)) ?? null;
}

export type StepStatus = 'attente' | 'en_cours' | 'termine' | 'erreur' | 'annule' | 'ignoree';

export const isFinal = (status: StepStatus) => status === 'termine' || status === 'erreur' || status === 'ignoree' || status === 'annule';

/** Ce qu'il faut savoir d'une étape finie pour décider de la suite. */
export interface Outcome {
  status: StepStatus;
  /** La sortie choisie (ou la réponse donnée, si elle correspond à une sortie). */
  choice: string | null;
}

/** Le lien est-il pris, d'après l'issue de son étape de départ ? */
export function isTaken(graph: Graph, link: ScenarioLink, source: Outcome): boolean {
  if (source.status === 'erreur') return link.when === 'erreur' || link.when === 'toujours';
  if (source.status !== 'termine') return false;
  switch (link.when) {
    case 'toujours':
      return true;
    case 'erreur':
      return false;
    case 'choix':
      return source.choice !== null && link.choice !== undefined && same(link.choice, source.choice);
    case 'termine':
      // Avec des sorties nommées, « termine » est la suite par défaut : quand aucun choix ne correspond.
      return choicesOf(graph, link.from).length === 0 || source.choice === null;
  }
}

/** Une étape en attente : prête, ignorée (aucun lien pris), ou pas encore décidable. */
export function readiness(graph: Graph, stepId: string, outcomeOf: (id: string) => Outcome): 'prete' | 'ignoree' | 'attente' {
  const links = graph.incoming.get(stepId) ?? [];
  if (links.length === 0) return 'prete';
  let taken = false;
  for (const link of links) {
    const source = outcomeOf(link.from);
    if (!isFinal(source.status)) return 'attente';
    if (isTaken(graph, link, source)) taken = true;
  }
  return taken ? 'prete' : 'ignoree';
}

/** Les étapes qu'on atteint depuis une étape en suivant les liens (hors retours), elle comprise. */
function reachable(graph: Graph, from: string, reverse = false): Set<string> {
  const seen = new Set<string>([from]);
  const todo = [from];
  while (todo.length > 0) {
    const id = todo.pop()!;
    const next = reverse
      ? (graph.incoming.get(id) ?? []).map((l) => l.from)
      : (graph.outgoing.get(id) ?? []).filter((l) => !graph.back.has(l)).map((l) => l.to);
    for (const other of next) {
      if (!seen.has(other)) {
        seen.add(other);
        todo.push(other);
      }
    }
  }
  return seen;
}

/** Les étapes qu'on atteint depuis celle-ci en suivant les liens (hors retours), elle comprise. */
export const downstream = (graph: Graph, from: string): Set<string> => reachable(graph, from);

/** Le corps d'une boucle : les étapes sur les chemins de la cible du retour jusqu'à son départ (les deux comprises). */
export function loopBody(graph: Graph, link: ScenarioLink): Set<string> {
  const after = reachable(graph, link.to);
  const before = reachable(graph, link.from, true);
  return new Set([...after].filter((id) => before.has(id)));
}

/** Les étapes qui donnent leur liste à une étape « pour chaque ». */
export function listGivers(graph: Graph): Set<string> {
  const givers = new Set<string>();
  for (const step of graph.steps) if (step.forEach) for (const link of graph.incoming.get(step.id)!) givers.add(link.from);
  return givers;
}
