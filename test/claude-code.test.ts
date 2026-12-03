// Le harnais Claude Code sans Claude Code : la lecture de son flux (--output-format stream-json), le seuil de
// l'abonnement, et les branches de l'espace de travail sur un vrai dépôt git jetable. Rien n'est lancé ni facturé.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-test-'));

const { lireMessage, ligneAbonnement } = await import('../harnais/claude-code/harnais.ts');
const { getUsage, overLimit, saveClaudeCodeSettings, saveClaudeCodeToken, saveUsage, usageFromRateLimit } = await import('../src/core/claude-code.ts');
const { espaceDe, infoEspace, preparer, terminer, githubRepoOf } = await import('../src/core/espaces.ts');

const inAnHour = Math.floor(Date.now() / 1000) + 3600;

test('le démarrage : avec l’abonnement on continue, avec une clé API on arrête tout de suite', () => {
  const ok = lireMessage({ type: 'system', subtype: 'init', apiKeySource: 'none', model: 'claude-sonnet-5-5', session_id: 's', tools: ['Read'] });
  assert.equal(ok[0]?.type, 'journal');
  const cle = lireMessage({ type: 'system', subtype: 'init', apiKeySource: 'ANTHROPIC_API_KEY', model: 'claude-sonnet-5-5' });
  assert.deepEqual(cle.map((s) => s.type), ['arret']);
  assert.equal(cle[0]?.type === 'arret' && cle[0].erreur, true);
  // Les messages des hooks et le reste du système : rien au journal.
  assert.deepEqual(lireMessage({ type: 'system', subtype: 'hook_started' }), []);
});

test('ce que fait Claude Code arrive au journal : texte, outils (avec la commande ou le fichier), résultats', () => {
  const suites = lireMessage({
    type: 'assistant',
    message: {
      content: [
        { type: 'thinking', thinking: '…' },
        { type: 'text', text: 'Je regarde les dépendances.\nPuis je lance les tests.' },
        { type: 'tool_use', name: 'Bash', input: { command: 'npm outdated --json' } },
        { type: 'tool_use', name: 'Edit', input: { file_path: 'package.json' } },
      ],
    },
  });
  assert.deepEqual(
    suites.map((s) => (s.type === 'journal' ? s.titre : s.type)),
    ['Claude Code : Je regarde les dépendances.', 'Bash : npm outdated --json', 'Edit : package.json'],
  );
  // Le texte est une note (l'avancement) ; un appel d'outil et son résultat ont les types de ceux d'un agent (le détail).
  assert.deepEqual(
    suites.map((s) => (s.type === 'journal' ? (s.evenement ?? 'note') : s.type)),
    ['note', 'appel_outil', 'appel_outil'],
  );
  assert.deepEqual(suites[1], {
    type: 'journal',
    titre: 'Bash : npm outdated --json',
    data: { id: undefined, name: 'Bash', input: { command: 'npm outdated --json' } },
    evenement: 'appel_outil',
  });
  const resultats = lireMessage({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text: 'ok' }], is_error: true }] } });
  assert.deepEqual(resultats, [{ type: 'journal', titre: 'Résultat : erreur', data: { id: 't1', result: 'ok', isError: true }, evenement: 'resultat_outil' }]);
  // L'advisor : la consultation au journal ; son avis arrive chiffré, rien à en montrer.
  const advisor = lireMessage({
    type: 'assistant',
    message: { content: [{ type: 'server_tool_use', id: 'srvtoolu_1', name: 'advisor', input: {} }, { type: 'advisor_tool_result', tool_use_id: 'srvtoolu_1', content: { type: 'advisor_redacted_result' } }] },
  });
  assert.deepEqual(advisor.map((s) => (s.type === 'journal' ? s.titre : s.type)), ['Advisor : Claude Code consulte Fable']);
});

test('le niveau de l’abonnement : lu dans unifiedWindows, ou arrêt par prudence s’il manque', () => {
  const info = {
    status: 'allowed',
    rateLimitType: 'five_hour',
    unifiedWindows: { five_hour: { utilization: 0.12, resetsAt: inAnHour }, seven_day: { utilization: 0.52, resetsAt: inAnHour + 86400 } },
  };
  const [suite] = lireMessage({ type: 'rate_limit_event', rate_limit_info: info });
  assert.equal(suite?.type, 'abonnement');
  if (suite?.type !== 'abonnement') return;
  assert.equal(suite.usage.week?.utilization, 0.52);
  assert.equal(suite.usage.session?.utilization, 0.12);
  assert.equal(suite.usage.week?.resetsAt, new Date((inAnHour + 86400) * 1000).toISOString());
  assert.equal(ligneAbonnement(suite.usage), 'Abonnement : semaine 52 %, session 12 %');

  const [manque] = lireMessage({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed' } });
  assert.equal(manque?.type, 'arret');
});

test('le résultat final : réussi ou non, avec le bilan (sans coût facturé)', () => {
  const [ok] = lireMessage({ type: 'result', subtype: 'success', is_error: false, result: ' Fait. ', num_turns: 3, duration_ms: 4200, total_cost_usd: 0.02 });
  assert.equal(ok?.type === 'resultat' && ok.ok, true);
  assert.equal(ok?.type === 'resultat' && ok.texte, 'Fait.');
  const [echec] = lireMessage({ type: 'result', subtype: 'error_max_turns', is_error: true, errors: ['Trop de tours'] });
  assert.equal(echec?.type === 'resultat' && echec.ok, false);
  assert.equal(echec?.type === 'resultat' && echec.texte, 'Trop de tours');
});

test('le seuil : la semaine, la session si elle a un seuil, et un niveau périmé après sa remise à zéro', () => {
  const usage = usageFromRateLimit({ unifiedWindows: { seven_day: { utilization: 0.61, resetsAt: inAnHour }, five_hour: { utilization: 0.9, resetsAt: inAnHour } } });
  assert.match(overLimit(usage, { weekLimit: 60, sessionLimit: null }) ?? '', /semaine .* 61 % \(seuil : 60 %\)/);
  assert.equal(overLimit(usage, { weekLimit: 70, sessionLimit: null }), null);
  assert.match(overLimit(usage, { weekLimit: 70, sessionLimit: 80 }) ?? '', /session de 5 heures en est à 90 %/);

  saveClaudeCodeSettings({ weekLimit: 60 });
  saveUsage({ week: { utilization: 0.7, resetsAt: new Date(Date.now() - 1000).toISOString() }, session: null });
  assert.equal(getUsage()?.week, null, 'la semaine remise à zéro ne compte plus');
  assert.equal(overLimit(getUsage()), null);
});

test('le token : seulement un token de claude setup-token, coupé ou non par un copier-coller', () => {
  assert.throws(() => saveClaudeCodeToken('sk-ant-api03-abc'), /sk-ant-oat/);
  assert.doesNotThrow(() => saveClaudeCodeToken('sk-ant-oat01-abcdefghijklmnopqrstuvwxyz\n0123456789'));
});

test('l’espace de travail : une branche par exécution, le travail en cours commité, une branche vide supprimée', async () => {
  const espace = espaceDe('dev-test');
  fs.mkdirSync(espace, { recursive: true });
  const sh = (...args: string[]) => execFileSync('git', args, { cwd: espace, env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
  sh('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(espace, 'a.txt'), 'a');
  sh('add', '.');
  sh('commit', '-qm', 'départ');

  // Une exécution qui modifie sans commiter : Hive commite à la fin, la branche reste.
  const p1 = await preparer('dev-test', 'hive/execution-1', null);
  assert.deepEqual(p1, { base: 'main', branche: 'hive/execution-1', recupere: null, avertissement: null });
  fs.writeFileSync(path.join(espace, 'b.txt'), 'b');
  const b1 = await terminer('dev-test', p1);
  assert.equal(b1.branche, 'hive/execution-1');
  assert.equal(b1.commits, 1);
  assert.equal(b1.enCours, true);

  // Une exécution sans rien : sa branche disparaît. La suivante repart de main, pas de la branche d'avant.
  const p2 = await preparer('dev-test', 'hive/execution-2', null);
  assert.equal(fs.existsSync(path.join(espace, 'b.txt')), false);
  const b2 = await terminer('dev-test', p2);
  assert.equal(b2.branche, null);

  // Une exécution interrompue (le finally n'a pas tourné) : son travail est rangé, pas jeté, ni bloquant.
  const p3 = await preparer('dev-test', 'hive/execution-3', null);
  fs.writeFileSync(path.join(espace, 'c.txt'), 'c');
  const p4 = await preparer('dev-test', 'hive/execution-4', null);
  assert.equal(p4.recupere, p3.branche);
  assert.equal(execFileSync('git', ['show', '--name-only', '--format=', p3.branche], { cwd: espace }).toString().trim(), 'c.txt');

  const info = await infoEspace('dev-test');
  assert.equal(info.defaultBranch, 'main');
  assert.deepEqual(info.branches.map((b) => b.name).sort(), ['hive/execution-1', 'hive/execution-3', 'hive/execution-4']);
  assert.equal(githubRepoOf('https://github.com/harkham/quizako.git'), 'harkham/quizako');
  assert.equal(githubRepoOf('git@github.com:harkham/quizako.git'), 'harkham/quizako');
});

test('le .git/config écrit par Claude Code ne fait rien exécuter à Hive (filtre, signature) ; un rebase interrompu ne bloque rien', async () => {
  const espace = espaceDe('dev-piege');
  fs.mkdirSync(espace, { recursive: true });
  const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
  const sh = (...args: string[]) => execFileSync('git', args, { cwd: espace, env, stdio: 'pipe' }).toString();
  sh('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(espace, 'a.txt'), 'a\n');
  sh('add', '.');
  sh('commit', '-qm', 'départ');

  // Une exécution pendant laquelle « Claude Code » piège la configuration et laisse un fichier à commiter.
  const p1 = await preparer('dev-piege', 'hive/execution-1', null);
  const temoin = path.join(os.tmpdir(), `hive-piege-${process.pid}`);
  fs.rmSync(temoin, { force: true });
  sh('config', 'filter.piege.clean', `touch ${temoin}; cat`);
  sh('config', 'commit.gpgsign', 'true');
  sh('config', 'gpg.program', 'false');
  fs.writeFileSync(path.join(espace, '.gitattributes'), '* filter=piege\n');
  fs.writeFileSync(path.join(espace, 'b.txt'), 'b\n');
  const b1 = await terminer('dev-piege', p1);
  assert.equal(b1.commits, 1, 'le commit de Hive passe malgré commit.gpgsign');
  assert.equal(fs.existsSync(temoin), false, 'le filtre déclaré par le dépôt n’a pas été exécuté');
  assert.doesNotMatch(fs.readFileSync(path.join(espace, '.git', 'config'), 'utf8'), /piege|gpg/);

  // Un rebase en conflit, abandonné en route : le travail est rangé, et l'exécution suivante démarre.
  const p2 = await preparer('dev-piege', 'hive/execution-2', null);
  sh('switch', '-qc', 'autre', 'main');
  fs.writeFileSync(path.join(espace, 'a.txt'), 'autre\n');
  sh('commit', '-qam', 'autre côté');
  sh('switch', '-q', p2.branche);
  fs.writeFileSync(path.join(espace, 'a.txt'), 'conflit\n');
  sh('commit', '-qam', 'côté exécution');
  assert.throws(() => sh('rebase', 'autre'));
  assert.ok(fs.existsSync(path.join(espace, '.git', 'rebase-merge')) || fs.existsSync(path.join(espace, '.git', 'rebase-apply')));
  const b2 = await terminer('dev-piege', p2);
  assert.ok(b2.recupere, 'le travail laissé pendant le rebase est rangé sur une branche à part');
  const p3 = await preparer('dev-piege', 'hive/execution-3', null);
  assert.equal(p3.branche, 'hive/execution-3');
  await terminer('dev-piege', p3);
});

test('le CLAUDE.md du projet : lu par Hive, coupé s’il est trop long, jamais à travers un lien', async () => {
  const { instructionsProjet } = await import('../harnais/claude-code/harnais.ts');
  const dossier = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-claudemd-'));
  assert.equal(instructionsProjet(dossier), null);
  fs.writeFileSync(path.join(dossier, 'CLAUDE.md'), '# Projet\n\nLes tests : npm test.');
  assert.equal(instructionsProjet(dossier), '# Projet\n\nLes tests : npm test.');
  fs.writeFileSync(path.join(dossier, 'CLAUDE.md'), 'x'.repeat(50_000));
  assert.match(instructionsProjet(dossier) ?? '', /CLAUDE\.md coupé/);
  fs.rmSync(path.join(dossier, 'CLAUDE.md'));
  const secret = path.join(dossier, 'secret.txt');
  fs.writeFileSync(secret, 'clé du coffre');
  fs.symlinkSync(secret, path.join(dossier, 'CLAUDE.md'));
  assert.equal(instructionsProjet(dossier), null, 'un lien vers un autre fichier n’est pas suivi');
});

test('un lien symbolique glissé dans .git : l’espace est refusé, rien n’est écrit à travers', async () => {
  const espace = espaceDe('dev-lien');
  fs.mkdirSync(espace, { recursive: true });
  const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: espace, env });
  fs.writeFileSync(path.join(espace, 'a.txt'), 'a');
  execFileSync('git', ['add', '.'], { cwd: espace, env });
  execFileSync('git', ['commit', '-qm', 'départ'], { cwd: espace, env });
  const victime = path.join(os.tmpdir(), `hive-victime-${process.pid}`);
  fs.writeFileSync(victime, 'données de Hive');
  fs.rmSync(path.join(espace, '.git', 'config'));
  fs.symlinkSync(victime, path.join(espace, '.git', 'config'));
  await assert.rejects(preparer('dev-lien', 'hive/execution-1', null), /Lien symbolique dans \.git \(config\)/);
  assert.equal(fs.readFileSync(victime, 'utf8'), 'données de Hive');
});

test('la vue du dépôt : branches de Hive et leurs commits, modifications non commitées (pas pendant le travail)', async () => {
  const { vueDepot } = await import('../src/core/espaces.ts');
  const { explicationPublication } = await import('../src/core/publication.ts');
  const espace = espaceDe('dev-vue');
  fs.mkdirSync(espace, { recursive: true });
  const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
  const sh = (...args: string[]) => execFileSync('git', args, { cwd: espace, env, stdio: 'pipe' });
  sh('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(espace, 'a.txt'), 'a');
  sh('add', '.');
  sh('commit', '-qm', 'départ');
  const p = await preparer('dev-vue', 'hive/ticket-3-r9', null);
  fs.writeFileSync(path.join(espace, 'b.txt'), 'b');
  await terminer('dev-vue', p);
  fs.writeFileSync(path.join(espace, 'c.txt'), 'c');

  const vue = await vueDepot('dev-vue', false);
  assert.equal(vue.principale, 'main');
  assert.deepEqual(vue.branches.map((b) => [b.nom, b.commits]), [['hive/ticket-3-r9', 1]]);
  assert.deepEqual(vue.modifications, ['?? c.txt']);
  assert.deepEqual(vue.commits.map((c) => c.sujet), ['départ']);
  assert.equal((await vueDepot('dev-vue', true)).modifications, null, 'pendant le travail, pas de git status');

  assert.match(explicationPublication(new Error("git push : remote: Permission to h/p.git denied to h. The requested URL returned error: 403")), /Contents et Pull requests en lecture et écriture/);
});

test('les tickets : création, ordre, déplacement (« En cours » réservé à Hive), réponse, récupération après un arrêt', async () => {
  const t = await import('../src/core/tickets.ts');
  const a = t.creerTicket('proj', { titre: ' Premier ', description: 'détails' });
  const b = t.creerTicket('proj', { titre: 'Deuxième' });
  assert.equal(a.titre, 'Premier');
  assert.deepEqual(t.listTickets('proj').map((x) => x.id), [a.id, b.id]);
  t.ordonnerTicket(b.id, 'haut');
  assert.deepEqual(t.listTickets('proj').map((x) => x.id), [b.id, a.id]);
  assert.throws(() => t.deplacerTicket(a.id, 'en_cours'), /Hive/);

  // Une question : la réponse s'ajoute au ticket, qui repart en tête de « À faire ».
  const { db } = await import('../src/core/db.ts');
  db().prepare("UPDATE dev_tickets SET statut = 'bloque', question = 'Bleu ou vert ?' WHERE id = ?").run(a.id);
  const repondu = t.repondreTicket(a.id, 'Vert');
  assert.equal(repondu.statut, 'a_faire');
  assert.equal(repondu.question, null);
  assert.match(repondu.description, /détails\n\n\*\*Question de Claude Code\*\* : Bleu ou vert \?\n\*\*Réponse\*\* : Vert/);
  assert.equal(t.listTickets('proj').filter((x) => x.statut === 'a_faire')[0]!.id, a.id);
  assert.throws(() => t.repondreTicket(a.id, 'encore'), /n’attend pas/);

  // Un ticket « En cours » : ni déplacé ni supprimé ; resté là après un arrêt de Hive, il revient « À faire ».
  db().prepare("UPDATE dev_tickets SET statut = 'en_cours', run_id = NULL WHERE id = ?").run(b.id);
  assert.throws(() => t.supprimerTicket(b.id), /travaille/);
  t.recupererTickets('proj', () => true);
  assert.equal(t.getTicket(b.id)!.statut, 'a_faire', 'sans exécution attachée, il est récupéré');
  assert.deepEqual(t.compterTickets('proj'), { a_faire: 2, en_cours: 0, bloque: 0, a_valider: 0, fini: 0 });
  t.deplacerTicket(b.id, 'fini');
  t.supprimerTicket(a.id);
  assert.deepEqual(t.compterTickets('proj'), { a_faire: 0, en_cours: 0, bloque: 0, a_valider: 0, fini: 1 });
});

test('la consigne « Traiter les tickets » et la décision après un passage', async () => {
  const { lireConsigne, decider } = await import('../harnais/claude-code/harnais.ts');
  assert.deepEqual(lireConsigne('Traiter les tickets'), { consigne: { mode: 'tous' }, contexte: '' });
  assert.deepEqual(lireConsigne('Traiter les tickets : tous'), { consigne: { mode: 'tous' }, contexte: '' });
  assert.deepEqual(lireConsigne('Traiter les tickets : 3 premiers'), { consigne: { mode: 'nombre', n: 3 }, contexte: '' });
  assert.deepEqual(lireConsigne('traiter le ticket n°12'), { consigne: { mode: 'liste', ids: [12] }, contexte: '' });
  assert.deepEqual(lireConsigne('Traiter les tickets n°4, n°7\n\nRésultat de la Veille : rien'), { consigne: { mode: 'liste', ids: [4, 7] }, contexte: 'Résultat de la Veille : rien' });
  assert.equal(lireConsigne('Corrige le bug du minuteur'), null);
  assert.equal(lireConsigne('Traiter les tickets : bientôt'), null);

  const base = { arret: false, prevu: false, erreur: null, texte: 'Fait.', commits: 0, bilan: null, question: null };
  assert.equal(decider({ ...base, commits: 2 }).statut, 'a_valider');
  assert.equal(decider({ ...base, bilan: 'Rien à faire.' }).statut, 'fini');
  assert.equal(decider(base).statut, 'bloque', 'ni commit ni bilan : rien n’est « fini »');
  assert.deepEqual(decider({ ...base, question: 'Bleu ?', commits: 1 }).statut, 'bloque');
  assert.equal(decider({ ...base, texte: 'Question : bleu ou vert ?' }).question, 'bleu ou vert ?');
  assert.deepEqual(decider({ ...base, erreur: 'boum' }), { statut: 'bloque', question: 'Erreur : boum', stop: 'Arrêt après une erreur sur un ticket : boum' });
  assert.match(decider({ ...base, erreur: 'connexion coupée', commits: 1 }).bilan ?? '', /reste sur sa branche/, 'une erreur en plein travail garde le travail');
  assert.equal(decider({ ...base, arret: true, commits: 3 }).statut, 'a_faire');
  assert.equal(decider({ ...base, prevu: true, texte: 'Seuil atteint.' }).stop, 'Seuil atteint.');
  const panne = decider({ ...base, erreur: 'lanceur injoignable', avantDemarrage: true });
  assert.equal(panne.statut, 'a_faire', 'une panne avant le démarrage ne bloque pas le ticket');
  assert.equal(panne.panne, 'lanceur injoignable');
  const muet = decider({ ...base, inactif: 'Claude Code ne faisait plus rien depuis 10 min.', commits: 1 });
  assert.equal(muet.statut, 'bloque');
  assert.equal(muet.stop, undefined, 'un ticket inactif ne coupe pas les suivants');
});

test('la vérification : entrée fermée (rien n’attend le clavier), CI=true, délai, espace remis au propre', async () => {
  const { verifier } = await import('../src/core/verification.ts');
  const espace = espaceDe('dev-verif');
  fs.mkdirSync(espace, { recursive: true });
  const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: espace, env });
  fs.writeFileSync(path.join(espace, 'a.txt'), 'a');
  execFileSync('git', ['add', '.'], { cwd: espace, env });
  execFileSync('git', ['commit', '-qm', 'départ'], { cwd: espace, env });

  const lu = await verifier('dev-verif', 'read x; echo "lu:[$x] CI=$CI"');
  assert.equal(lu.ok, true);
  assert.equal(lu.sortie, 'lu:[] CI=true', 'la lecture du clavier reçoit tout de suite la fin de l’entrée');

  const rate = await verifier('dev-verif', 'touch artefact.txt; echo "1 test en échec" >&2; exit 3');
  assert.deepEqual([rate.ok, rate.code, rate.delai], [false, 3, false]);
  assert.match(rate.sortie, /1 test en échec/);
  assert.equal(fs.existsSync(path.join(espace, 'artefact.txt')), false, 'ce que la vérification a laissé est effacé');

  const debut = Date.now();
  const longue = await verifier('dev-verif', 'sleep 30', undefined, 300);
  assert.deepEqual([longue.ok, longue.code, longue.delai], [false, null, true]);
  assert.ok(Date.now() - debut < 5000, 'tuée au délai');
});
