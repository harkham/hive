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

/** Ce que Claude dit dans une réponse (ses blocs de texte). */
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

/** Le résumé d'une suite d'étapes de détail : « carnet_lire (2 fois), web_search, dont 1 en erreur ». */
export function resumeDetails(events: EvenementJournal[]): string {
  const comptes = new Map<string, number>();
  for (const event of events) {
    if (event.type !== 'appel_outil') continue;
    const nom = String(donnees(event).name ?? event.title);
    comptes.set(nom, (comptes.get(nom) ?? 0) + 1);
  }
  const parties = [...comptes].map(([nom, n]) => (n > 1 ? `${nom} (${n} fois)` : nom));
  if (parties.length === 0) {
    const requetes = events.filter((e) => e.type === 'requete_claude').length;
    parties.push(requetes ? `${requetes} requête${requetes > 1 ? 's' : ''} à Claude` : `${events.length} étape${events.length > 1 ? 's' : ''}`);
  }
  const erreurs = events.filter((e) => e.type === 'resultat_outil' && donnees(e).isError).length;
  return `${parties.join(', ')}${erreurs ? `, dont ${erreurs} en erreur` : ''}`;
}
