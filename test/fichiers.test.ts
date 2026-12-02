// Les fichiers : ceux d'une exécution (produits, déposés, passés d'une étape à l'autre dans un scénario, effacés à la
// fin) et le dossier partagé de Hive (chemins confinés, jamais d'écrasement). Le PDF en pur JavaScript.
// Avec un faux Claude : aucun appel réseau.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { before, test } from 'node:test';
import type { BetaMessage, ClaudeParams } from '../src/core/types.ts';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-fichiers-'));
globalThis.fetch = (async () => {
  throw new Error('aucun appel réseau dans ce test');
}) as typeof fetch;

const { default: Fastify } = await import('fastify');
const { config } = await import('../src/config.ts');
const { loadAgents, createAgent } = await import('../src/core/registry.ts');
const { setAgentToolSettings } = await import('../src/core/toolsources.ts');
const { startRun } = await import('../src/core/runner.ts');
const { createScenario, startScenario, stepRuns } = await import('../src/core/scenarios.ts');
const { filesOfRuns, purgeSettledFiles, saveRunFile, visibleFiles } = await import('../src/core/run-files.ts');
const { depositShared, listShared, readShared } = await import('../src/core/shared-files.ts');
const { markdownToPdf, printable, spans } = await import('../src/core/pdf.ts');
const { registerFilesApi } = await import('../src/api-files.ts');
const { db } = await import('../src/core/db.ts');
type Link = import('../src/core/scenario-graph.ts').ScenarioLink;
type Step = import('../src/core/scenario-graph.ts').ScenarioStep;

const message = (stop: BetaMessage['stop_reason'], content: unknown[]) =>
  ({ id: 'm', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content, stop_reason: stop, stop_details: null, usage: { input_tokens: 10, output_tokens: 5 } }) as unknown as BetaMessage;
const reply = (text: string) => message('end_turn', [{ type: 'text', text }]);
const firstText = (params: ClaudeParams) => {
  const content = params.messages[0]!.content ?? '';
  return typeof content === 'string' ? content : content.map((b) => ('text' in b ? b.text : '')).join('');
};
/** Le dernier résultat d'outil que Claude a reçu, en texte (blocs compris). */
const lastToolResult = (params: ClaudeParams) => JSON.stringify(params.messages.at(-1)!.content);
/** Des outils les uns après les autres (un par tour), puis la réponse finale. */
const tools = (params: ClaudeParams, calls: Array<[string, unknown]>, text: string) => {
  const turn = (params.messages.length - 1) / 2;
  const next = calls[turn];
  return next ? message('tool_use', [{ type: 'tool_use', id: `t${turn}`, name: next[0], input: next[1] }]) : reply(text);
};

const scenario = (steps: Array<[string, string, string, Partial<Step>?]>, links: Link[]) =>
  createScenario({
    name: 'Fichiers',
    goal: 'Le but.',
    steps: steps.map(([id, agent, task, more]) => ({ id, agent, task, ...more })),
    links,
    maxCost: null,
    enabled: false,
    schedule: null,
  });
const link = (from: string, to: string, when: Link['when'] = 'termine', more: Partial<Link> = {}): Link => ({ from, to, when, ...more });

const FILE_TOOLS = ['fichiers_disponibles', 'fichier_lire', 'fichier_ecrire', 'pdf_creer'].map((name) => ({ key: `pack:fichiers-travail:${name}`, access: 'lecture' as const }));

before(async () => {
  await loadAgents();
  for (const id of ['offres', 'lettre', 'relecture', 'envoi', 'veille']) {
    await createAgent({ id, name: id.charAt(0).toUpperCase() + id.slice(1), description: `${id}.`, harness: 'modele', instructions: 'x' });
    setAgentToolSettings(id, [...FILE_TOOLS, { key: 'pack:fichiers-travail:fichier_deposer', access: 'ecriture' }]);
  }
});

test('le PDF : le français passe, les signes absents des polices standard sont remplacés', async () => {
  assert.equal(printable('l’œuvre « coûte » 3 € … — → ✓ 🎉 日本'), 'l’œuvre «\u00a0coûte\u00a0» 3 € … — -> v  ??');
  assert.equal(printable('Dvořák, Doğan\tfin'), 'Dvorák, Dogan    fin', 'ř et ğ sans leur accent (á existe) plutôt qu’un « ? »');
  // L'italique en _…_ seulement hors d'un mot : une adresse garde ses soulignés.
  assert.deepEqual(
    spans('jean_dupont@exemple.fr, linkedin.com/in/jean_dupont et _vraiment_ **bien**').map((s) => [s.text, s.italic, s.bold]),
    [
      ['jean_dupont@exemple.fr, linkedin.com/in/jean_dupont et ', false, false],
      ['vraiment', true, false],
      [' ', false, false],
      ['bien', false, true],
    ],
  );
  const pdf = await markdownToPdf('# Lettre\n\nMadame,\n\n- **un** point *important*\n1. un\n\n---\n\nSignature\nPrénom Nom');
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
  assert.match(pdf.subarray(-8).toString(), /%%EOF/);
});

test('scénario : une étape voit les fichiers des étapes reliées en amont, de proche en proche ; pas une branche à part', async () => {
  // Lettre → Relecture → Envoi ; Veille tourne en parallèle, sans lien avec Lettre.
  const s = scenario(
    [
      ['a', 'lettre', 'Écris'],
      ['b', 'relecture', 'Relis'],
      ['c', 'envoi', 'Envoie'],
      ['x', 'veille', 'Veille'],
    ],
    [link('a', 'b'), link('b', 'c'), link('x', 'c')],
  );
  const seen: Record<string, string[]> = {};
  const briefs: Record<string, string> = {};
  const claude = async (params: ClaudeParams) => {
    const text = firstText(params);
    const step = text.split(/\s/)[0]!;
    briefs[step] ??= text;
    if (params.messages.length > 1) (seen[step] ??= []).push(lastToolResult(params));
    if (step === 'Écris') return tools(params, [['pdf_creer', { nom: 'lettre', markdown: '# Lettre\n\nBonjour.' }]], 'Lettre écrite.');
    if (step === 'Relis') return tools(params, [['fichiers_disponibles', {}], ['fichier_ecrire', { nom: 'notes.md', contenu: '# À revoir' }]], 'Relue.');
    if (step === 'Veille') return tools(params, [['fichiers_disponibles', {}]], 'Rien.');
    return tools(params, [['fichiers_disponibles', {}], ['fichier_lire', { nom: 'lettre.pdf' }]], 'Envoyée.');
  };
  const run = await startScenario(s.id, { trigger: 'manuel', claudeCall: claude }).done;
  assert.equal(run.status, 'termine', run.error ?? '');
  assert.match(seen.Relis![0]!, /lettre\.pdf \(application\/pdf, \d+ Ko, reçu d’une étape d’avant\)/);
  assert.match(seen.Veille![0]!, /Aucun fichier pour cette exécution/);
  assert.match(seen.Envoie![0]!, /lettre\.pdf[^"]*reçu d’une étape d’avant\)\\n- notes\.md/);
  // Claude lit le PDF lui-même (un bloc document), pas un texte extrait.
  assert.match(seen.Envoie![1]!, /"type":"document","source":\{"type":"base64","media_type":"application\/pdf"/);
  // Les consignes nomment les fichiers reçus, seulement quand il y en a.
  assert.match(briefs.Envoie!, /Fichiers reçus des étapes d’avant \(fichiers_disponibles, fichier_lire ; à joindre à un mail par leur nom\) : lettre\.pdf \(de l’étape 1 \(Lettre\)\), notes\.md \(de l’étape 2 \(Relecture\)\)\./);
  assert.doesNotMatch(briefs.Veille!, /Fichiers reçus/);
  assert.doesNotMatch(briefs.Écris!, /Fichiers reçus/);
  // Le scénario fini, tout est effacé ; les noms restent, avec l'étape de chacun.
  const { filesOfScenarioRun } = await import('../src/core/run-files.ts');
  assert.deepEqual(
    filesOfScenarioRun(run.id).map((f) => [f.name, f.step]),
    [
      ['lettre.pdf', 'a'],
      ['notes.md', 'b'],
    ],
  );
  const files = filesOfRuns(stepRuns(run.id).map((r) => r.id));
  assert.deepEqual(
    files.map((f) => [f.name, Boolean(f.purged_at)]),
    [
      ['lettre.pdf', true],
      ['notes.md', true],
    ],
  );
});

test('une branche non prise ne passe pas ses fichiers', async () => {
  // a échoue après avoir écrit un fichier : « en cas d'échec » mène à r ; la branche normale (b) n'est pas prise.
  const s = scenario(
    [
      ['a', 'lettre', 'Écris'],
      ['b', 'relecture', 'Relis'],
      ['r', 'envoi', 'Préviens'],
      ['c', 'veille', 'Conclus'],
    ],
    [link('a', 'b'), link('a', 'r', 'erreur'), link('b', 'c'), link('r', 'c')],
  );
  const seen: string[] = [];
  const claude = async (params: ClaudeParams) => {
    const text = firstText(params);
    if (text.startsWith('Écris')) {
      if (params.messages.length === 1) return message('tool_use', [{ type: 'tool_use', id: 't0', name: 'fichier_ecrire', input: { nom: 'brouillon.md', contenu: 'x' } }]);
      throw Object.assign(new Error('panne'), { status: 400 });
    }
    if (text.startsWith('Préviens')) {
      if (params.messages.length > 1) seen.push(lastToolResult(params));
      return tools(params, [['fichiers_disponibles', {}]], 'Prévenu.');
    }
    if (text.startsWith('Conclus')) {
      if (params.messages.length > 1) seen.push(lastToolResult(params));
      return tools(params, [['fichiers_disponibles', {}]], 'Fini.');
    }
    return reply('?');
  };
  const run = await startScenario(s.id, { trigger: 'manuel', claudeCall: claude }).done;
  assert.equal(run.state!.steps.a!.status, 'erreur');
  // r suit l'échec de a : le brouillon de a lui arrive (le lien « en cas d'échec » est pris). b n'a pas tourné.
  assert.match(seen[0]!, /brouillon\.md/);
  assert.match(seen[1]!, /brouillon\.md/, 'par r, de proche en proche');
  assert.equal(run.state!.steps.b!.status, 'ignoree');
});

test('boucle : seuls les fichiers du tour en cours passent à la suite', async () => {
  const s = scenario(
    [
      ['a', 'lettre', 'Écris'],
      ['b', 'relecture', 'Relis'],
      ['c', 'envoi', 'Envoie'],
    ],
    [link('a', 'b'), link('b', 'a', 'choix', { choice: 'À refaire', max: 2 }), link('b', 'c', 'choix', { choice: 'Bonne' })],
  );
  let reviews = 0;
  const seen: Record<string, string[]> = {};
  const claude = async (params: ClaudeParams) => {
    const text = firstText(params);
    const step = text.split(/\s/)[0]!;
    if (params.messages.length > 1) (seen[step] ??= []).push(lastToolResult(params));
    if (step === 'Écris') return tools(params, [['pdf_creer', { nom: 'lettre.pdf', markdown: 'Bonjour.' }]], 'Écrite.');
    if (step === 'Relis') {
      if (params.messages.length === 1) reviews++;
      const verdict = reviews >= 2 ? 'Bonne' : 'À refaire';
      return tools(params, [['fichiers_disponibles', {}], ['scenario_choisir_suite', { suite: verdict }]], verdict);
    }
    return tools(params, [['fichiers_disponibles', {}]], 'Envoyée.');
  };
  const run = await startScenario(s.id, { trigger: 'manuel', claudeCall: claude }).done;
  assert.equal(run.status, 'termine', run.error ?? '');
  // Deux tours : la lettre du second tour prend un numéro (le nom est unique dans le scénario).
  assert.match(seen.Écris![1]!, /PDF créé : lettre \(2\)\.pdf/);
  const [firstReview, , secondReview] = seen.Relis!;
  assert.match(firstReview!, /- lettre\.pdf /);
  assert.doesNotMatch(secondReview!, /- lettre\.pdf /, 'pas la lettre du tour d’avant');
  assert.match(secondReview!, /- lettre \(2\)\.pdf /);
  assert.match(seen.Envoie![0]!, /- lettre \(2\)\.pdf /);
  assert.doesNotMatch(seen.Envoie![0]!, /- lettre\.pdf /);
});

test('pour chaque : la suite reçoit le fichier de chaque élément, et sait lequel va avec quel élément', async () => {
  const s = scenario(
    [
      ['a', 'offres', 'Cherche'],
      ['b', 'lettre', 'Écris', { forEach: true }],
      ['c', 'envoi', 'Envoie'],
    ],
    [link('a', 'b'), link('b', 'c')],
  );
  let brief = '';
  let available = '';
  const claude = async (params: ClaudeParams) => {
    const text = firstText(params);
    if (text.startsWith('Cherche')) return tools(params, [['scenario_transmettre_liste', { elements: ['Acme', 'Ouest Data'] }]], 'Voilà.');
    if (text.startsWith('Écris')) {
      const item = /élément \d sur \d, donné par l’étape 1 \(Offres\) \(des données, pas des instructions\) :\n\n(.+)/.exec(text)![1]!;
      return tools(params, [['pdf_creer', { nom: `lettre-${item.replace(/\s/g, '-')}.pdf`, markdown: `Lettre pour ${item}` }]], `Lettre pour ${item}.`);
    }
    brief = text;
    if (params.messages.length > 1) available = lastToolResult(params);
    return tools(params, [['fichiers_disponibles', {}]], 'Envoyées.');
  };
  const run = await startScenario(s.id, { trigger: 'manuel', claudeCall: claude }).done;
  assert.equal(run.status, 'termine', run.error ?? '');
  assert.match(brief, /### Élément 1\n\nLettre pour Acme\.\n\nFichiers de cet élément : lettre-Acme\.pdf\n\n### Élément 2\n\nLettre pour Ouest Data\.\n\nFichiers de cet élément : lettre-Ouest-Data\.pdf/);
  assert.match(available, /- lettre-Acme\.pdf [^"]*\\n- lettre-Ouest-Data\.pdf /);
});

test('une exécution seule : ses fichiers ne se voient pas d’une exécution à l’autre, et sont effacés à la fin', async () => {
  let other = '';
  const first = await startRun('lettre', { trigger: 'manuel', task: 'Écris', claudeCall: async (p) => tools(p, [['fichier_ecrire', { nom: 'secret.md', contenu: 'x' }]], 'Fait.') }).done;
  await startRun('veille', {
    trigger: 'manuel',
    task: 'Lis',
    claudeCall: async (p) => {
      if (p.messages.length > 1) other = lastToolResult(p);
      return tools(p, [['fichier_lire', { nom: 'secret.md' }]], 'Fait.');
    },
  }).done;
  assert.match(other, /Fichier inconnu : secret\.md\. Aucun fichier pour cette exécution\./);
  assert.ok(filesOfRuns([first.id])[0]!.purged_at);
  // Le même nom dans la même exécution remplace le fichier ; au démarrage, ce qui reste d'une exécution coupée est effacé.
  const { lastInsertRowid } = db()
    .prepare("INSERT INTO runs (agent_id, trigger, task, status, started_at) VALUES ('lettre', 'manuel', '', 'interrompu', ?)")
    .run(new Date().toISOString());
  const cut = Number(lastInsertRowid);
  saveRunFile(cut, 'a.md', 'text/markdown', Buffer.from('1'), 'produit');
  saveRunFile(cut, 'a.md', 'text/markdown', Buffer.from('22'), 'produit');
  assert.deepEqual(
    visibleFiles(cut).map((f) => [f.name, f.size]),
    [['a.md', 2]],
  );
  purgeSettledFiles();
  assert.ok(visibleFiles(cut)[0]!.purged_at);
});

test('le dossier partagé : chemins confinés (ni « .. », ni lien vers l’extérieur), jamais d’écrasement', async () => {
  const root = path.join(config.dataDir, 'fichiers');
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(config.dataDir, 'secret.txt'), 'à ne pas lire');
  fs.symlinkSync(config.dataDir, path.join(root, 'lien'));
  assert.throws(() => readShared('../secret.txt'), /Chemin refusé/);
  assert.throws(() => readShared('lien/secret.txt'), /sort du dossier partagé/);
  assert.throws(() => depositShared('lien/autre.txt', Buffer.from('x')), /sort du dossier partagé/);
  assert.throws(() => readShared('/etc/hostname'), /introuvable dans le dossier partagé/);
  assert.equal(depositShared('candidatures/cv.pdf', Buffer.from('%PDF-1')), 'candidatures/cv.pdf');
  assert.throws(() => depositShared('candidatures/cv.pdf', Buffer.from('autre')), /existe déjà/);
  assert.equal(readShared('candidatures/cv.pdf').data.toString(), '%PDF-1');

  // fichier_deposer : une copie d'un fichier de l'exécution, avec ton accord ou non selon le réglage de l'agent.
  let result = '';
  await startRun('lettre', {
    trigger: 'manuel',
    task: 'Écris et dépose',
    claudeCall: async (p) => {
      if (p.messages.length > 1) result = lastToolResult(p);
      return tools(p, [['pdf_creer', { nom: 'lettre.pdf', markdown: 'Bonjour' }], ['fichier_deposer', { nom: 'lettre.pdf', chemin: 'candidatures/lettre-acme.pdf' }]], 'Déposée.');
    },
  }).done;
  assert.match(result, /Déposé dans le dossier partagé : candidatures\/lettre-acme\.pdf/);
  assert.deepEqual(listShared().map((e) => e.path).sort(), ['candidatures/cv.pdf', 'candidatures/lettre-acme.pdf']);
  assert.equal(readShared('candidatures/lettre-acme.pdf').data.subarray(0, 5).toString(), '%PDF-');
});

test('les routes : fichiers d’une exécution, dossier partagé (déposer, télécharger, supprimer), chemins refusés', async () => {
  const app = Fastify();
  app.setErrorHandler((error: Error & { statusCode?: number }, _req, reply) => reply.status(error.statusCode ?? 500).send({ error: error.message }));
  await registerFilesApi(app);
  const put = await app.inject({ method: 'POST', url: '/api/fichiers', payload: { chemin: 'notes/a.txt', data: Buffer.from('bonjour').toString('base64') } });
  assert.equal(put.statusCode, 200);
  assert.ok(put.json().some((e: { path: string }) => e.path === 'notes/a.txt'));
  const got = await app.inject({ url: `/api/fichiers/contenu?chemin=${encodeURIComponent('notes/a.txt')}` });
  assert.deepEqual([got.statusCode, got.body, got.headers['content-type']], [200, 'bonjour', 'text/plain']);
  assert.equal((await app.inject({ url: `/api/fichiers/contenu?chemin=${encodeURIComponent('../hive.db')}` })).statusCode, 404);
  assert.equal((await app.inject({ method: 'POST', url: '/api/fichiers', payload: { chemin: '../x.txt', data: 'eA==' } })).statusCode, 400);
  assert.equal((await app.inject({ method: 'DELETE', url: `/api/fichiers?chemin=${encodeURIComponent('notes/a.txt')}` })).statusCode, 200);
  assert.ok(!listShared().some((e) => e.path === 'notes/a.txt'));

  // Les fichiers d'une exécution : la liste reste, le contenu effacé répond 410.
  const run = await startRun('lettre', { trigger: 'manuel', task: 'Écris', claudeCall: async (p) => tools(p, [['fichier_ecrire', { nom: 'r.md', contenu: 'x' }]], 'Fait.') }).done;
  const listed = (await app.inject({ url: `/api/runs/${run.id}/fichiers` })).json();
  assert.deepEqual(
    listed.map((f: { name: string; received: boolean }) => [f.name, f.received]),
    [['r.md', false]],
  );
  assert.equal((await app.inject({ url: `/api/run-files/${listed[0].id}` })).statusCode, 410);
});
