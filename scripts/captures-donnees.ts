// Les données inventées des captures du README (npm run captures, scripts/captures.ts) : des agents, des notes, des
// exécutions passées, une conversation avec un mail à valider, un scénario arrêté sur sa question. Tout est inventé :
// les noms, les adresses (example.org) et les montants.
// Importé par captures.ts une fois l'environnement posé (DATA_DIR jetable, faux Claude) : les modules de src/ lisent leur
// configuration à l'import.
import http from 'node:http';
import { API_KEY_SECRET } from '../src/core/anthropic.ts';
import { createConversation } from '../src/core/conversations.ts';
import { db } from '../src/core/db.ts';
import { createMailAccount } from '../src/core/mail.ts';
import { ajouterRetour, createNote, type NoteInput } from '../src/core/notes.ts';
import { createAgent, getReadyAgent } from '../src/core/registry.ts';
import { startRun, type ClaudeCall } from '../src/core/runner.ts';
import { END } from '../src/core/scenario-graph.ts';
import { createScenario, startScenario } from '../src/core/scenarios.ts';
import { refreshSchedules } from '../src/core/scheduler.ts';
import { saveSettings } from '../src/core/settings.ts';
import { getAgentToolSettings, setAgentToolSettings } from '../src/core/toolsources.ts';
import type { AgentSettings, BetaMessage, ToolAccess } from '../src/core/types.ts';
import { setSecret } from '../src/core/vault.ts';

type Block = Record<string, unknown>;

// ---- Les réponses de Claude, écrites d'avance.
let numero = 0;
function reponse(stop: string, content: Block[], usage: Block = {}): BetaMessage {
  return {
    id: `msg_capture_${++numero}`,
    type: 'message',
    role: 'assistant',
    model: 'claude-opus-5-5',
    content,
    stop_reason: stop,
    stop_details: null,
    usage: { input_tokens: 5200, output_tokens: 900, cache_read_input_tokens: 4100, cache_creation_input_tokens: 0, ...usage },
  } as unknown as BetaMessage;
}
const texte = (text: string): Block => ({ type: 'text', text });
const outil = (name: string, input: Block): Block => ({ type: 'tool_use', id: `toolu_capture_${++numero}`, name, input });
const fini = (text: string, usage?: Block) => reponse('end_turn', [texte(text)], usage);
const appel = (avant: string, ...blocs: Block[]) => reponse('tool_use', [...(avant ? [texte(avant)] : []), ...blocs]);

/** Un faux Claude pour une exécution lancée ici : les réponses dans l'ordre (l'agent, puis ceux à qui il confie une tâche). */
function fauxClaude(reponses: BetaMessage[]): ClaudeCall {
  return async () => {
    const suivante = reponses.shift();
    if (!suivante) throw new Error('Le faux Claude n’a plus de réponse prévue');
    return suivante;
  };
}

/**
 * Le faux serveur de l'API, pour ce que l'interface lance elle-même (la conversation vocale) : branché par
 * ANTHROPIC_BASE_URL. Il répond selon la requête, sans état, donc autant de fois qu'on refait la capture : Hive confie
 * la question à Dépenses, Dépenses répond, puis Hive répond en une phrase. Chaque réponse se fait attendre un peu, pour
 * que l'interface montre qu'il réfléchit (captures.ts règle ses temps d'attente là-dessus).
 */
export const DELAI_FAUX_SERVEUR = 1200;
export function fauxServeurClaude(port: number): Promise<void> {
  const message = (content: Block[], stop: string) => ({
    id: `msg_capture_${++numero}`,
    type: 'message',
    role: 'assistant',
    model: 'claude-opus-5-5',
    content,
    stop_reason: stop,
    stop_sequence: null,
    usage: { input_tokens: 4800, output_tokens: 60, cache_read_input_tokens: 3900, cache_creation_input_tokens: 0 },
  });
  // Le chat lit ses réponses en flux : les événements SSE de l'API, bloc par bloc.
  const enFlux = (m: ReturnType<typeof message>) => {
    const evenements: Block[] = [{ type: 'message_start', message: { ...m, content: [], stop_reason: null } }];
    m.content.forEach((bloc, index) => {
      if (bloc.type === 'text') {
        evenements.push({ type: 'content_block_start', index, content_block: { type: 'text', text: '' } });
        evenements.push({ type: 'content_block_delta', index, delta: { type: 'text_delta', text: bloc.text } });
      } else {
        evenements.push({ type: 'content_block_start', index, content_block: { ...bloc, input: {} } });
        evenements.push({ type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(bloc.input) } });
      }
      evenements.push({ type: 'content_block_stop', index });
    });
    evenements.push({ type: 'message_delta', delta: { stop_reason: m.stop_reason, stop_sequence: null }, usage: { output_tokens: 60 } }, { type: 'message_stop' });
    return evenements.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
  };
  const serveur = http.createServer((req, res) => {
    let corps = '';
    req.on('data', (morceau) => (corps += morceau));
    req.on('end', () => {
      const requete = JSON.parse(corps || '{}') as { stream?: boolean; messages?: Array<{ content: unknown }>; tools?: Array<{ name: string }> };
      const derniere = requete.messages?.at(-1)?.content;
      const resultat = Array.isArray(derniere) && derniere.some((b: Block) => b.type === 'tool_result');
      const hive = (requete.tools ?? []).some((t) => t.name === 'agent_depenses');
      const m = !hive
        ? message([texte('Sorties en novembre : 212 € pour 150 € prévus, dont 96 € pour le dîner du 21/11.')], 'end_turn')
        : resultat
          ? message([texte('Tu as dépensé 212 euros en sorties en novembre, 62 de plus que prévu, surtout à cause du dîner du 21.')], 'end_turn')
          : message([outil('agent_depenses', { tache: 'Le total des sorties de novembre, comparé au budget.' })], 'tool_use');
      setTimeout(() => {
        res.writeHead(200, { 'content-type': requete.stream ? 'text/event-stream' : 'application/json', 'request-id': 'req_capture' });
        res.end(requete.stream ? enFlux(m) : JSON.stringify(m));
      }, DELAI_FAUX_SERVEUR);
    });
  });
  return new Promise((resolve) => serveur.listen(port, '127.0.0.1', resolve));
}

/** Range une exécution (et son journal) dans le passé : elle vient de tourner, avec le faux Claude. */
function dater(runId: number, debut: Date, dureeS: number) {
  const fin = new Date(debut.getTime() + dureeS * 1000);
  db().prepare('UPDATE runs SET started_at = ?, ended_at = ? WHERE id = ?').run(debut.toISOString(), fin.toISOString(), runId);
  const evenements = db().prepare('SELECT id FROM run_events WHERE run_id = ? ORDER BY id').all(runId) as Array<{ id: number }>;
  evenements.forEach((e, i) => {
    const at = new Date(debut.getTime() + Math.round((dureeS * 1000 * i) / Math.max(1, evenements.length - 1)));
    db().prepare('UPDATE run_events SET at = ? WHERE id = ?').run(at.toISOString(), e.id);
  });
}
const ilYA = (minutes: number) => new Date(Date.now() - minutes * 60_000);

/** Remplit le Hive jetable, et renvoie de quoi trouver les pages à photographier. */
export async function remplir(): Promise<{ conversation: number; veille: number; scenarioRun: number }> {
  // La clé API est factice : le faux Claude répond à sa place. Le compte d'envoi aussi : aucun mail ne part.
  setSecret(API_KEY_SECRET, 'sk-ant-api03-captures-du-readme-0000000000000000');
  createMailAccount({ label: 'Perso', fromAddress: 'moi@example.org', fromName: 'Alex', host: 'smtp.example.org', port: 465, security: 'ssl', username: 'moi@example.org', password: 'factice', dailyLimit: 20 });

  // ---- Les agents créés sur le site, en plus des trois livrés.
  const role = (consigne: string) => `${consigne}\n\nRéponds en français, court et concret. Les montants en euros.\n`;
  await createAgent({ id: 'veille', name: 'Veille', harness: 'modele', description: 'Chaque lundi, les nouveautés de la semaine sur les sujets suivis dans le carnet : cinq points, avec leurs sources.', instructions: role('Tu fais la veille sur les sujets notés dans le carnet.') });
  await createAgent({ id: 'depenses', name: 'Dépenses', harness: 'modele', description: 'Fait le point sur les dépenses : totaux par catégorie, comparaison au budget, dépenses inhabituelles.', instructions: role('Tu tiens les comptes du foyer.') });
  await createAgent({ id: 'rapports', name: 'Rapports', harness: 'modele', description: 'Met en page bilans et comptes rendus dans un PDF d’une page.', instructions: role('Tu mets en page des documents clairs.') });

  const regler = (id: string, reglages: Partial<AgentSettings>) => saveSettings(getReadyAgent(id), reglages);
  regler('veille', { enabled: true, schedule: '0 7 * * 1', model: 'claude-sonnet-5-5', task: 'Fais la veille de la semaine.' });
  regler('depenses', { enabled: true, schedule: '0 8 1 * *', model: 'claude-sonnet-5-5', monthlyBudget: 5, task: 'Fais le bilan du mois passé.' });
  regler('rapports', { model: 'claude-haiku-5-5' });
  regler('carnet', { enabled: true, schedule: '0 9 * * 0' });
  refreshSchedules();

  const activer = (agent: string, outils: Array<[string, ToolAccess]>) =>
    setAgentToolSettings(agent, [...getAgentToolSettings(agent).map((t) => ({ key: t.tool_key, access: t.access })), ...outils.map(([key, access]) => ({ key, access }))]);
  activer('veille', [['pack:web:web_search', 'lecture'], ['pack:web:web_fetch', 'lecture'], ['pack:carnet:carnet_lire', 'lecture'], ['pack:notifications:notifier', 'ecriture']]);
  activer('depenses', [['pack:carnet:carnet_lire', 'lecture'], ['pack:carnet:carnet_chercher', 'lecture']]);
  activer('rapports', [['pack:fichiers-travail:pdf_creer', 'lecture']]);
  activer('hive', [['pack:mail:mail_envoyer', 'validation'], ['pack:mail:mail_comptes', 'lecture']]);
  activer('carnet', [['harnais:carnet_supprimer', 'validation']]);

  // ---- Le carnet.
  const note = (title: string, content: string, autre: Partial<NoteInput> = {}) => createNote({ title, content, author: 'moi', scope: 'global', pinned: true, ...autre });
  note('Préférences', 'Réponses en français, courtes. Les montants en euros, arrondis à l’euro au-delà de 100 €. Les dates au format 12/03.');
  const sujets = note('Sujets de veille', '- Accessibilité du web\n- Performances des pages\n- Nouveautés de Node.js et de TypeScript\n\nPas plus de cinq points par semaine, chacun avec sa source.', { scope: 'agents', agents: ['veille'] });
  const budget = note('Budget mensuel', '| Catégorie | Budget |\n|---|---|\n| Courses | 400 € |\n| Sorties | 150 € |\n| Transports | 90 € |\n| Abonnements | 60 € |', { scope: 'agents', agents: ['depenses'] });
  note('Format des rapports', 'Trois parties courtes : l’essentiel en deux phrases, les chiffres, ce qui change le mois prochain. Pas de jargon.');
  note('Contacts', 'Camille, trésorière de l’association : camille@example.org.', { pinned: false });
  note('Jardin partagé', 'Arrosage le mardi et le vendredi en juillet et août. Clé du cabanon chez la voisine du 2e.', { pinned: false });
  const doublon = createNote({ title: 'Budget des courses', content: 'Courses : 400 € par mois.', author: 'depenses', scope: 'global', pinned: false });

  // ---- Des conversations plus anciennes, pour la liste du chat.
  for (const [titre, texteReponse, jours] of [
    ['Idées de menus pour la semaine', 'Cinq dîners rapides, avec une seule liste de courses.', 6],
    ['Résumer le compte rendu de l’AG', 'Trois décisions, deux actions à suivre.', 4],
    ['Quel train pour Lyon samedi ?', 'Le 8 h 04 arrive à 10 h 01.', 3],
    ['Relancer le devis de la toiture', 'Brouillon prêt, à envoyer lundi.', 1],
  ] as Array<[string, string, number]>) {
    const c = createConversation('hive', titre);
    const r = await startRun('hive', { trigger: 'chat', task: titre, conversationId: c.id, claudeCall: fauxClaude([fini(texteReponse)]) }).done;
    dater(r.id, ilYA(jours * 1440), 9);
    db().prepare('UPDATE conversations SET created_at = ?, updated_at = ? WHERE id = ?').run(ilYA(jours * 1440).toISOString(), ilYA(jours * 1440).toISOString(), c.id);
  }

  // ---- Le bilan d'octobre, fait par Dépenses le 1er novembre (planifié). Les dates et les mois sont fixes : ils vont
  // avec les textes des réponses.
  {
    const r = await startRun('depenses', { trigger: 'planifie', task: 'Fais le bilan du mois passé.', claudeCall: fauxClaude([fini('**Octobre : 702 €**, dans le budget (700 €) à 2 € près. Les sorties dépassent de 38 € (deux concerts).')]) }).done;
    dater(r.id, new Date('2026-11-01T07:00:02Z'), 41);
  }

  // ---- La veille du lundi (planifiée) : le carnet, deux recherches faites par l'API, puis le résumé.
  const recherche = (id: string, query: string, resultats: Array<[string, string]>): Block[] => [
    { type: 'server_tool_use', id, name: 'web_search', input: { query } },
    { type: 'web_search_tool_result', tool_use_id: id, content: resultats.map(([title, url]) => ({ type: 'web_search_result', title, url, encrypted_content: 'x', page_age: '3 jours' })) },
  ];
  const veille = await startRun('veille', {
    trigger: 'planifie',
    task: 'Fais la veille de la semaine.',
    claudeCall: fauxClaude([
      appel('Je relis d’abord les sujets suivis.', outil('carnet_lire', { id: sujets.id })),
      reponse(
        'end_turn',
        [
          ...recherche('srvtoolu_a', 'accessibilité web nouveautés semaine', [['Les nouveaux critères de contraste, expliqués', 'https://a11y.example/contraste'], ['Lecteurs d’écran : ce qui change cet hiver', 'https://blog.example/lecteurs-ecran']]),
          ...recherche('srvtoolu_b', 'Node.js nouvelle version fonctionnalités', [['Node.js : la version de décembre', 'https://nodejs.example/blog/decembre'], ['TypeScript sans compilation, un an après', 'https://dev.example/ts-natif']]),
          texte(
            '**Veille du 30/11 : cinq points**\n\n' +
              '1. **Contraste** : un guide pratique sur les nouveaux critères, avec des exemples avant/après ([a11y.example](https://a11y.example/contraste)).\n' +
              '2. **Lecteurs d’écran** : deux mises à jour changent la lecture des tableaux ([blog.example](https://blog.example/lecteurs-ecran)).\n' +
              '3. **Node.js** : la version de décembre accélère le démarrage et stabilise le test runner ([nodejs.example](https://nodejs.example/blog/decembre)).\n' +
              '4. **TypeScript** : un retour d’expérience sur le TypeScript exécuté sans compilation ([dev.example](https://dev.example/ts-natif)).\n' +
              '5. **Performances** : rien de marquant cette semaine.',
          ),
        ],
        { server_tool_use: { web_search_requests: 2 }, input_tokens: 18400, output_tokens: 1400 },
      ),
    ]),
  }).done;
  dater(veille.id, new Date('2026-11-30T06:00:03Z'), 96);

  // ---- La conversation principale : Hive confie le bilan à Dépenses, puis prépare un mail, qui attend ton accord.
  const bilan =
    '**Novembre : 742 €** pour un budget de 700 €, soit **42 € de plus**.\n\n' +
    '| Catégorie | Dépensé | Budget | Écart |\n|---|---|---|---|\n' +
    '| Courses | 386 € | 400 € | −14 € |\n| Sorties | 212 € | 150 € | **+62 €** |\n| Transports | 84 € | 90 € | −6 € |\n| Abonnements | 60 € | 60 € | 0 € |\n\n' +
    'Le dépassement vient des sorties : le dîner d’anniversaire du 21/11 (96 €). Sans lui, le mois est dans le budget.';
  const conversation = createConversation('hive', 'Fais-moi le point sur les dépenses de novembre');
  const point = await startRun('hive', {
    trigger: 'chat',
    task: 'Fais-moi le point sur les dépenses de novembre, par catégorie.',
    conversationId: conversation.id,
    claudeCall: fauxClaude([
      appel('', outil('agent_depenses', { tache: 'Le total des dépenses de novembre par catégorie, comparé au budget, avec ce qui explique un écart.' })),
      appel('Je relis le budget.', outil('carnet_lire', { id: budget.id })),
      fini(bilan.replace('**Novembre : 742 €**', 'Novembre : 742 €')),
      fini(bilan),
    ]),
  }).done;
  dater(point.id, ilYA(14), 38);
  db().prepare('UPDATE runs SET started_at = ?, ended_at = ? WHERE parent_run_id = ?').run(ilYA(14).toISOString(), ilYA(13.6).toISOString(), point.id);
  const csv = 'categorie;depense;budget\nCourses;386;400\nSorties;212;150\nTransports;84;90\nAbonnements;60;60\n';
  const envoi = await startRun('hive', {
    trigger: 'chat',
    task: 'Envoie ce récapitulatif à Camille, avec le détail en CSV.',
    conversationId: conversation.id,
    claudeCall: fauxClaude([
      appel(
        '',
        outil('mail_envoyer', {
          a: ['camille@example.org'],
          objet: 'Dépenses de novembre',
          texte: 'Bonjour Camille,\n\nVoici le point de novembre : 742 € pour un budget de 700 €. Le dépassement vient des sorties (dîner du 21/11). Le détail par catégorie est en pièce jointe.\n\nBonne journée,\nAlex',
          pieces_jointes: [{ nom: 'depenses-novembre.csv', contenu: csv }],
        }),
      ),
      fini('Le mail est prêt, avec le détail en CSV : il part dès que tu l’acceptes.'),
    ]),
  }).done;
  dater(envoi.id, ilYA(3), 11);
  db().prepare('UPDATE conversations SET created_at = ?, updated_at = ? WHERE id = ?').run(ilYA(14).toISOString(), ilYA(3).toISOString(), conversation.id);

  // ---- Carnet range le carnet : une suppression attend ton accord.
  {
    const r = await startRun('carnet', {
      trigger: 'planifie',
      task: 'Relis le carnet et propose du rangement.',
      claudeCall: fauxClaude([
        appel('« Budget des courses » répète le budget mensuel.', outil('carnet_supprimer', { id: doublon.id, raison: 'doublon de « Budget mensuel », qui donne déjà les courses (400 €)' })),
        fini('Une note en double : sa suppression attend ton accord. Le reste est à jour.'),
      ]),
    }).done;
    dater(r.id, new Date('2026-11-29T08:00:02Z'), 23);
  }
  // Un retour sur la veille, comme « Ton retour » sous son résultat.
  ajouterRetour({ agentId: 'veille', agentName: 'Veille', runId: veille.id, quoi: 'À corriger', texte: 'Pas de point « rien de marquant » : quatre points suffisent.' });

  // ---- Le scénario du 1er du mois : Dépenses, Rapports, ta réponse, Courrier. Il reste arrêté sur sa question, en vrai.
  const scenario = createScenario({
    name: 'Bilan du mois',
    goal: 'Le 1er de chaque mois, le bilan des dépenses du mois passé, mis en page et envoyé à Camille après mon accord.',
    enabled: true,
    schedule: '0 9 1 * *',
    maxCost: 2,
    steps: [
      { id: 'bilan', agent: 'depenses', task: 'Le bilan du mois passé, par catégorie, comparé au budget.' },
      { id: 'pdf', agent: 'rapports', task: 'Mets le bilan en page dans un PDF d’une page.' },
      { id: 'accord', kind: 'demander', agent: '', task: 'J’envoie le bilan à Camille ?' },
      { id: 'envoi', agent: 'courrier', task: 'Envoie le PDF à camille@example.org, avec un mot de deux lignes.' },
    ],
    links: [
      { from: 'bilan', to: 'pdf', when: 'termine' },
      { from: 'pdf', to: 'accord', when: 'termine' },
      { from: 'accord', to: 'envoi', when: 'choix', choice: 'Envoyer' },
      { from: 'accord', to: END, when: 'choix', choice: 'Pas ce mois-ci' },
    ],
  });
  const { scenarioRunId } = startScenario(scenario.id, {
    trigger: 'manuel',
    claudeCall: fauxClaude([
      fini(bilan),
      appel('', outil('pdf_creer', { nom: 'bilan-novembre.pdf', titre: 'Bilan de novembre', markdown: `# Bilan de novembre\n\n${bilan}` })),
      fini('Le bilan tient sur une page : **bilan-novembre.pdf**.'),
    ]),
  });

  // Les notifications créées en chemin, lues : pas de pastille sur la cloche.
  await new Promise((r) => setTimeout(r, 800));
  db().prepare('UPDATE notifications SET read_at = ? WHERE read_at IS NULL').run(new Date().toISOString());
  return { conversation: conversation.id, veille: veille.id, scenarioRun: scenarioRunId };
}
