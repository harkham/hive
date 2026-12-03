// Le journal en mode « Avancement » (web/src/avancement.ts) : ce qui est montré, ce qui est replié, et le résumé.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { elementsAvancement, paroleDe, resumeDetails, type EvenementJournal } from '../web/src/avancement.ts';

let id = 0;
const ev = (type: string, title = '', data: unknown = null): EvenementJournal => ({ id: ++id, type, title, data });
const forme = (events: EvenementJournal[]) => elementsAvancement(events).map((e) => (e.type === 'details' ? `détails ×${e.events.length}` : e.event.title || e.event.type));

test('Claude Code : ses phrases et les notes restent, ses outils se replient en une ligne par suite', () => {
  const events = [
    ev('log', 'Claude Code démarré : claude-sonnet-5-5, avec l’abonnement'),
    ev('log', 'Claude Code : Je lis le ticket.', { texte: 'Je lis le ticket.' }),
    ev('appel_outil', 'Read : src/a.ts', { id: 't1', name: 'Read', input: {} }),
    ev('resultat_outil', 'Résultat', { id: 't1', result: '…', isError: false }),
    ev('appel_outil', 'Bash : npm test', { id: 't2', name: 'Bash', input: {} }),
    ev('resultat_outil', 'Résultat : erreur', { id: 't2', result: '…', isError: true }),
    ev('log', 'Claude Code : Un test échoue, je corrige.', { texte: 'Un test échoue, je corrige.' }),
    ev('appel_outil', 'Edit : src/a.ts', { id: 't3', name: 'Edit', input: {} }),
    ev('resultat_outil', 'Résultat', { id: 't3', result: 'ok', isError: false }),
    ev('fin', 'Terminé'),
  ];
  assert.deepEqual(forme(events), [
    'Claude Code démarré : claude-sonnet-5-5, avec l’abonnement',
    'Claude Code : Je lis le ticket.',
    'détails ×4',
    'Claude Code : Un test échoue, je corrige.',
    'détails ×2',
    'Terminé',
  ]);
  assert.equal(paroleDe(events[1]!), 'Je lis le ticket.');
  assert.equal(paroleDe(events[0]!), null, 'une note du harnais n’est pas une phrase de Claude Code');
});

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

test('le résumé compte les outils par ce qu’ils font, les erreurs, et une fois seulement un outil de Hive', () => {
  assert.equal(
    resumeDetails([
      ev('appel_outil', 'Bash : npm test', { id: 'b1', name: 'Bash' }),
      ev('resultat_outil', 'Résultat : erreur', { id: 'b1', isError: true }),
      ev('appel_outil', 'Bash : git status', { id: 'b2', name: 'Bash' }),
      ev('appel_outil', 'Read : a.ts', { id: 'r1', name: 'Read' }),
      ev('appel_outil', 'Grep : x', { id: 'g1', name: 'Grep' }),
      ev('appel_outil', 'Glob : *.ts', { id: 'g2', name: 'Glob' }),
      ev('appel_outil', 'mcp__navigateur__browser_click', { id: 'n1', name: 'mcp__navigateur__browser_click' }),
      // Le même appel, vu dans le flux de Claude Code (en erreur) puis écrit par le pont.
      ev('appel_outil', 'mcp__hive__ticket_termine', { id: 'h1', name: 'mcp__hive__ticket_termine' }),
      ev('appel_outil', 'ticket_termine', { id: 'p1', input: {} }),
      ev('resultat_outil', 'ticket_termine (erreur)', { id: 'p1', isError: true }),
      ev('resultat_outil', 'Résultat : erreur', { id: 'h1', isError: true }),
    ]),
    '2 commandes, 1 fichier lu, 2 recherches, 1 action dans le navigateur, ticket_termine, dont 2 en erreur',
  );
  assert.equal(resumeDetails([ev('appel_outil', 'carnet_lire'), ev('appel_outil', 'carnet_lire')]), 'carnet_lire (2 fois)');
  assert.equal(resumeDetails([ev('requete_claude', 'Requête'), ev('reponse_claude', 'Réponse', { content: [] })]), '1 requête à Claude');
});
