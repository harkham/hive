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
  const resultats = lireMessage({ type: 'user', message: { content: [{ type: 'tool_result', content: [{ type: 'text', text: 'ok' }], is_error: true }] } });
  assert.deepEqual(resultats, [{ type: 'journal', titre: 'Résultat : erreur', data: { resultat: 'ok' } }]);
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
  const p1 = await preparer('dev-test', 1, null);
  assert.deepEqual(p1, { base: 'main', branche: 'hive/execution-1', recupere: null });
  fs.writeFileSync(path.join(espace, 'b.txt'), 'b');
  const b1 = await terminer('dev-test', p1);
  assert.equal(b1.branche, 'hive/execution-1');
  assert.equal(b1.commits, 1);
  assert.equal(b1.enCours, true);

  // Une exécution sans rien : sa branche disparaît. La suivante repart de main, pas de la branche d'avant.
  const p2 = await preparer('dev-test', 2, null);
  assert.equal(fs.existsSync(path.join(espace, 'b.txt')), false);
  const b2 = await terminer('dev-test', p2);
  assert.equal(b2.branche, null);

  // Une exécution interrompue (le finally n'a pas tourné) : son travail est rangé, pas jeté, ni bloquant.
  const p3 = await preparer('dev-test', 3, null);
  fs.writeFileSync(path.join(espace, 'c.txt'), 'c');
  const p4 = await preparer('dev-test', 4, null);
  assert.equal(p4.recupere, p3.branche);
  assert.equal(execFileSync('git', ['show', '--name-only', '--format=', p3.branche], { cwd: espace }).toString().trim(), 'c.txt');

  const info = await infoEspace('dev-test');
  assert.equal(info.defaultBranch, 'main');
  assert.deepEqual(info.branches.map((b) => b.name).sort(), ['hive/execution-1', 'hive/execution-3', 'hive/execution-4']);
  assert.equal(githubRepoOf('https://github.com/harkham/quizako.git'), 'harkham/quizako');
  assert.equal(githubRepoOf('git@github.com:harkham/quizako.git'), 'harkham/quizako');
});
