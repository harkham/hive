// Le harnais Claude Code face à un faux « claude » (un script placé en tête du PATH) : la vie du process sans quota.
// Le faux lit sa tâche sur l'entrée standard et joue le rôle demandé (fini, clé API, attente, seuil, secret affiché).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { before, test } from 'node:test';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-cc-'));
const faux = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-faux-claude-'));
fs.writeFileSync(
  path.join(faux, 'claude'),
  `#!/usr/bin/env node
let task = '';
process.stdin.on('data', (d) => (task += d)).on('end', () => {
  const out = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
  out({ type: 'system', subtype: 'init', apiKeySource: task.includes('cle-api') ? 'ANTHROPIC_API_KEY' : 'none', model: 'faux', session_id: 's', tools: [] });
  if (task.includes('seuil')) out({ type: 'rate_limit_event', rate_limit_info: { unifiedWindows: { seven_day: { utilization: 0.9, resetsAt: Math.floor(Date.now() / 1000) + 3600 } } } });
  if (/attendre|cle-api|seuil/.test(task)) return setInterval(() => {}, 1000);
  require('fs').writeFileSync('fait.txt', 'fait');
  out({ type: 'result', subtype: 'success', is_error: false, num_turns: 1, result: task.includes('secret') ? 'voici ' + process.env.CLAUDE_CODE_OAUTH_TOKEN : 'Fait.' });
});
`,
  { mode: 0o755 },
);
const PATH_NORMAL = process.env.PATH;
process.env.PATH = `${faux}:${PATH_NORMAL}`;

const { loadAgents, createAgent } = await import('../src/core/registry.ts');
const { startRun, cancelRun } = await import('../src/core/runner.ts');
const { saveClaudeCodeToken } = await import('../src/core/claude-code.ts');
const { espaceDe } = await import('../src/core/espaces.ts');
const { db } = await import('../src/core/db.ts');

const TOKEN = `sk-ant-oat01-${'a'.repeat(40)}`;

before(async () => {
  await loadAgents();
  await createAgent({ id: 'projet', name: 'Projet', description: 'Essai', harness: 'claude-code', instructions: 'Tu es le développeur.' });
  saveClaudeCodeToken(TOKEN);
  const espace = espaceDe('projet');
  fs.mkdirSync(espace, { recursive: true });
  const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: espace, env });
  fs.writeFileSync(path.join(espace, 'CLAUDE.md'), '# Projet');
  execFileSync('git', ['add', '.'], { cwd: espace, env });
  execFileSync('git', ['commit', '-qm', 'départ'], { cwd: espace, env });
});

const lancer = (task: string) => startRun('projet', { trigger: 'test', task });

test('une tâche menée au bout : sa réponse, et son travail commité sur sa branche', async () => {
  const run = await lancer('normal').done;
  assert.equal(run.status, 'termine', run.error ?? '');
  assert.match(run.result ?? '', /^Fait\.\n\nBranche hive\/execution-\d+ : 1 commit \(dont le travail en cours, commité par Hive\)\.$/);
});

test('une clé API à la place de l’abonnement : arrêt tout de suite, le process ne reste pas', async () => {
  const debut = Date.now();
  const run = await lancer('cle-api').done;
  assert.equal(run.status, 'erreur');
  assert.match(run.error ?? '', /clé API \(ANTHROPIC_API_KEY\)/);
  assert.ok(Date.now() - debut < 10_000);
});

test('« Arrêter » : Claude Code est tué, l’exécution finit arrêtée', async () => {
  const { runId, done } = lancer('attendre');
  setTimeout(() => cancelRun(runId), 600);
  const run = await done;
  assert.equal(run.status, 'annule');
});

test('le token affiché par une commande est masqué dans le résultat', async () => {
  const run = await lancer('secret').done;
  assert.equal(run.status, 'termine', run.error ?? '');
  assert.ok(!(run.result ?? '').includes(TOKEN));
  assert.match(run.result ?? '', /voici \[secret masqué\]/);
});

test('le seuil atteint pendant le travail : arrêt prévu (pas une erreur), puis plus rien ne se lance', async () => {
  const run = await lancer('seuil').done;
  assert.equal(run.status, 'termine', run.error ?? '');
  assert.match(run.result ?? '', /^Seuil atteint : la semaine de l’abonnement en est à 90 %/);
  const suivante = await lancer('normal').done;
  assert.match(suivante.result ?? '', /^Rien lancé : la semaine/);
  db().prepare("DELETE FROM dev_settings WHERE key = 'claude-code.usage'").run();
});

test('Claude Code absent : un message clair', async () => {
  process.env.PATH = '/usr/bin:/bin';
  try {
    const run = await lancer('normal').done;
    assert.equal(run.status, 'erreur');
    assert.match(run.error ?? '', /Claude Code n’est pas installé ici/);
  } finally {
    process.env.PATH = `${faux}:${PATH_NORMAL}`;
  }
});
