// Le journal en mode « Avancement » (web/src/avancement.ts) : ce qui est montré, ce qui est replié, et le résumé.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { elementsAvancement, paroleDe, resumeDetails, type EvenementJournal } from '../web/src/avancement.ts';

let id = 0;
const ev = (type: string, title = '', data: unknown = null): EvenementJournal => ({ id: ++id, type, title, data });
const forme = (events: EvenementJournal[]) => elementsAvancement(events).map((e) => (e.type === 'details' ? `détails ×${e.events.length}` : e.event.title || e.event.type));

test('un agent : le texte de ses réponses reste, une réponse sans texte va dans le détail', () => {
  const events = [
    ev('debut', 'Début'),
    ev('requete_claude', 'Requête'),
    ev('reponse_claude', 'Réponse', { content: [{ type: 'text', text: 'Je regarde le carnet.' }, { type: 'tool_use', name: 'carnet_lire' }] }),
    ev('appel_outil', 'carnet_lire', { id: 'a', input: {} }),
    ev('resultat_outil', 'carnet_lire', { id: 'a', result: '…', isError: false }),
    ev('requete_claude', 'Requête'),
    ev('reponse_claude', 'Réponse', { content: [{ type: 'tool_use', name: 'carnet_lire' }] }),
    ev('validation', 'Envoyer le mail'),
  ];
  assert.deepEqual(forme(events), ['Début', 'détails ×1', 'Réponse', 'détails ×4', 'Envoyer le mail']);
  assert.equal(paroleDe(events[2]!), 'Je regarde le carnet.');
});

test('le résumé compte les outils par leur nom, et les erreurs', () => {
  assert.equal(
    resumeDetails([
      ev('requete_claude', 'Requête'),
      ev('appel_outil', 'web_search', { id: 'w1', name: 'web_search' }),
      ev('resultat_outil', 'web_search (erreur)', { id: 'w1', isError: true }),
      ev('appel_outil', 'carnet_lire', { id: 'c1', input: {} }),
      ev('resultat_outil', 'carnet_lire', { id: 'c1', isError: false }),
      ev('appel_outil', 'carnet_lire', { id: 'c2', input: {} }),
    ]),
    'web_search, carnet_lire (2 fois), dont 1 en erreur',
  );
  assert.equal(resumeDetails([ev('requete_claude', 'Requête'), ev('reponse_claude', 'Réponse', { content: [] })]), '1 requête à Claude');
});
