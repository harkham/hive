// Le journal d'une exécution en mode « Avancement » (web/src/pages/Run.tsx) : ce que l'agent dit et décide, et une
// ligne qui résume chaque suite d'étapes de détail (requêtes à Claude, appels d'outils, leurs résultats).

/** Ce dont le classement a besoin d'un événement du journal. */
export interface EvenementJournal {
  id: number;
  type: string;
  title: string;
  data: unknown;
}

export type ElementAvancement<E extends EvenementJournal> = { type: 'evenement'; event: E } | { type: 'details'; events: E[] };

const donnees = (event: EvenementJournal) => (event.data ?? {}) as Record<string, any>;

/** Ce que Claude dit dans une réponse (ses blocs de texte), ou ce que Claude Code écrit entre deux actions. */
export function paroleDe(event: EvenementJournal): string | null {
  const data = donnees(event);
  if (event.type === 'reponse_claude') {
    const blocs = Array.isArray(data.content) ? (data.content as Array<Record<string, any>>) : [];
    const texte = blocs
      .filter((bloc) => bloc.type === 'text')
      .map((bloc) => String(bloc.text ?? '').trim())
      .filter(Boolean)
      .join('\n\n');
    return texte || null;
  }
  // Le harnais de Claude Code écrit chacune de ses phrases en note : « Claude Code : … », le texte entier dans data.texte.
  if (event.type === 'log' && event.title.startsWith('Claude Code : ') && typeof data.texte === 'string') return data.texte.trim() || null;
  return null;
}

const estDetail = (event: EvenementJournal) =>
  event.type === 'requete_claude' || event.type === 'appel_outil' || event.type === 'resultat_outil' || (event.type === 'reponse_claude' && !paroleDe(event));

/** Les éléments, dans l'ordre du journal : les étapes de détail qui se suivent n'en font qu'un. */
export function elementsAvancement<E extends EvenementJournal>(events: E[]): Array<ElementAvancement<E>> {
  const elements: Array<ElementAvancement<E>> = [];
  for (const event of events) {
    const dernier = elements.at(-1);
    if (!estDetail(event)) elements.push({ type: 'evenement', event });
    else if (dernier?.type === 'details') dernier.events.push(event);
    else elements.push({ type: 'details', events: [event] });
  }
  return elements;
}

// Les outils de Claude Code, comptés par ce qu'ils font ; un autre outil est compté sous son nom.
const FAMILLES: Array<[RegExp, (n: number) => string]> = [
  [/^Read$/, (n) => (n > 1 ? `${n} fichiers lus` : '1 fichier lu')],
  [/^(Grep|Glob|LS)$/, (n) => `${n} recherche${n > 1 ? 's' : ''}`],
  [/^(Edit|MultiEdit|Write|NotebookEdit)$/, (n) => `${n} modification${n > 1 ? 's' : ''}`],
  [/^Bash$/, (n) => `${n} commande${n > 1 ? 's' : ''}`],
  [/^mcp__navigateur__/, (n) => `${n} action${n > 1 ? 's' : ''} dans le navigateur`],
];

/** Le résumé d'une suite d'étapes de détail : « 3 commandes, 2 fichiers lus, dont 1 en erreur ». */
export function resumeDetails(events: EvenementJournal[]): string {
  // Un outil de Hive appelé par Claude Code (mcp__hive__…) est aussi écrit au journal par le pont, sous son propre nom :
  // l'appel vu dans le flux de Claude Code et son résultat ne sont pas comptés.
  const doublons = new Set(
    events.filter((e) => e.type === 'appel_outil' && String(donnees(e).name ?? '').startsWith('mcp__hive__')).map((e) => donnees(e).id),
  );
  const compte = (e: EvenementJournal) => !(donnees(e).id !== undefined && doublons.has(donnees(e).id));
  const comptes = new Map<string, { n: number; dire: (n: number) => string }>();
  for (const event of events) {
    if (event.type !== 'appel_outil' || !compte(event)) continue;
    const nom = String(donnees(event).name ?? event.title);
    const famille = FAMILLES.find(([motif]) => motif.test(nom));
    const cle = famille ? famille[0].source : nom;
    const actuel = comptes.get(cle) ?? { n: 0, dire: famille?.[1] ?? ((n: number) => (n > 1 ? `${nom} (${n} fois)` : nom)) };
    actuel.n++;
    comptes.set(cle, actuel);
  }
  const parties = [...comptes.values()].map(({ n, dire }) => dire(n));
  if (parties.length === 0) {
    const requetes = events.filter((e) => e.type === 'requete_claude').length;
    parties.push(requetes ? `${requetes} requête${requetes > 1 ? 's' : ''} à Claude` : `${events.length} étape${events.length > 1 ? 's' : ''}`);
  }
  const erreurs = events.filter((e) => e.type === 'resultat_outil' && donnees(e).isError && compte(e)).length;
  return `${parties.join(', ')}${erreurs ? `, dont ${erreurs} en erreur` : ''}`;
}
