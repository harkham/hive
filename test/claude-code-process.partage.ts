// Les tests du harnais Claude Code face à un faux « claude », partagés entre le lancement direct (en local,
// claude-code-process.test.ts) et le lancement par le lanceur de son conteneur (claude-code-lanceur.test.ts).
// Le faux lit sa tâche sur l'entrée standard et joue le rôle demandé (fini, clé API, attente, seuil, secret affiché).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

export const TOKEN = `sk-ant-oat01-${'a'.repeat(40)}`;

let dossierFaux = '';
/** Le dernier faux « claude » lancé est-il encore en vie ? */
function fauxEnVie(): boolean {
  const pid = Number(fs.readFileSync(path.join(dossierFaux, 'dernier.pid'), 'utf8'));
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Un dossier avec un faux « claude », à mettre en tête du PATH. */
export function fauxClaude(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-faux-claude-'));
  fs.writeFileSync(
    path.join(dir, 'claude'),
    `#!/usr/bin/env node
if (process.argv.includes('--version')) { console.log('0.0.0 (faux Claude Code)'); process.exit(0); }
require('fs').writeFileSync(require('path').join(__dirname, 'dernier.pid'), String(process.pid));
let task = '';
process.stdin.on('data', (d) => (task += d)).on('end', () => {
  const out = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
  out({ type: 'system', subtype: 'init', apiKeySource: task.includes('cle-api') ? 'ANTHROPIC_API_KEY' : 'none', model: 'faux', session_id: 's', tools: [] });
  if (process.argv[process.argv.indexOf('--advisor') + 1] === 'fable') out({ type: 'assistant', message: { content: [{ type: 'server_tool_use', id: 'srv', name: 'advisor', input: {} }] } });
  if (task.includes('seuil')) out({ type: 'rate_limit_event', rate_limit_info: { unifiedWindows: { seven_day: { utilization: 0.9, resetsAt: Math.floor(Date.now() / 1000) + 3600 } } } });
  if (task.includes('travail-puis-attendre')) require('fs').writeFileSync('fait.txt', task);
  // Le journal : une phrase, une commande qui affiche le token et son résultat, l'abonnement trois fois (deux niveaux).
  if (task.includes('journal')) {
    out({ type: 'assistant', message: { content: [{ type: 'text', text: 'Je regarde.' }, { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'echo ' + process.env.CLAUDE_CODE_OAUTH_TOKEN } }] } });
    out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: process.env.CLAUDE_CODE_OAUTH_TOKEN }] } });
    for (const u of [0.1, 0.1, 0.11]) out({ type: 'rate_limit_event', rate_limit_info: { unifiedWindows: { seven_day: { utilization: u, resetsAt: Math.floor(Date.now() / 1000) + 3600 } } } });
  }
  // Ce que Claude Code reçoit : ses arguments, et la configuration MCP (le pont, le navigateur).
  if (task.includes('config-mcp')) {
    const i = process.argv.indexOf('--mcp-config');
    const mcp = i < 0 ? null : JSON.parse(require('fs').readFileSync(process.argv[i + 1], 'utf8'));
    require('fs').writeFileSync(require('path').join(__dirname, 'config.json'), JSON.stringify({ argv: process.argv.slice(2), mcp }));
  }
  if (/attendre|cle-api|seuil/.test(task)) return setInterval(() => {}, 1000);
  // Les tickets : appeler un outil de Hive par le pont (la configuration MCP donnée à --mcp-config), comme Claude Code.
  const outil = async (name, args) => {
    const i = process.argv.indexOf('--mcp-config');
    if (i < 0) return;
    const hive = JSON.parse(require('fs').readFileSync(process.argv[i + 1], 'utf8')).mcpServers.hive;
    if (!hive) return;
    await fetch(hive.url, {
      method: 'POST',
      headers: { ...hive.headers, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    }).then((r) => r.text());
  };
  (async () => {
    if (task.includes('ticket-question')) await outil('ticket_question', { question: 'Bleu ou vert ?' });
    else if (task.includes('ticket-rien')) await outil('ticket_termine', { bilan: 'Rien à changer : c’était déjà bon.' });
    else if (!task.includes('ticket-vide')) {
      require('fs').writeFileSync('fait.txt', task);
      if (task.includes('ticket-fini')) await outil('ticket_termine', { bilan: 'Fait et vérifié (jeton ' + process.env.CLAUDE_CODE_OAUTH_TOKEN + ').' });
    }
    // Une tâche de fond dans sa propre session, comme Claude Code les lance (et Playwright son navigateur) : ni le
    // groupe ni la session du faux ne la contiennent.
    if (task.includes('laisser-session')) {
      const enfant = require('child_process').spawn('sleep', ['300'], { detached: true, stdio: 'ignore' });
      enfant.unref();
      require('fs').writeFileSync(require('path').join(__dirname, 'session.pid'), String(enfant.pid));
    }
    // Un serveur de développement laissé en arrière-plan, qui garde la sortie standard ouverte.
    if (task.includes('laisser-enfant')) {
      const enfant = require('child_process').spawn('sleep', ['300'], { stdio: 'inherit' });
      enfant.unref();
      require('fs').writeFileSync(require('path').join(__dirname, 'enfant.pid'), String(enfant.pid));
    }
    // Comme après le réveil par une tâche de fond : un premier résultat, puis un second, aux tokens cumulés.
    if (task.includes('deux-resultats')) out({ type: 'result', subtype: 'success', is_error: false, num_turns: 3, result: 'Presque.', modelUsage: { 'claude-sonnet-5-5': { inputTokens: 4, outputTokens: 8, cacheReadInputTokens: 100, cacheCreationInputTokens: 10 } } });
    out({
      type: 'result', subtype: 'success', is_error: false, num_turns: 1, total_cost_usd: 0.5,
      result: task.includes('secret') ? 'voici ' + process.env.CLAUDE_CODE_OAUTH_TOKEN : 'Fait.',
      modelUsage: { 'claude-sonnet-5-5': { inputTokens: 10, outputTokens: 20, cacheReadInputTokens: 300, cacheCreationInputTokens: 40, costUSD: 0.4 }, 'claude-fable-5-2': { inputTokens: 1, outputTokens: 2, costUSD: 0.1 } },
    });
  })();
});
`,
    { mode: 0o755 },
  );
  dossierFaux = dir;
  return dir;
}

/** L'agent « projet » (harnais Claude Code), son dépôt et le token. Après DATA_DIR et le reste de l'environnement. */
export async function preparerProjet(): Promise<void> {
  const { loadAgents, createAgent } = await import('../src/core/registry.ts');
  const { saveClaudeCodeToken } = await import('../src/core/claude-code.ts');
  const { espaceDe } = await import('../src/core/espaces.ts');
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
}

export async function lancer(task: string) {
  const { startRun } = await import('../src/core/runner.ts');
  return startRun('projet', { trigger: 'test', task });
}

/** Les tests communs aux deux façons de lancer Claude Code. */
export function testsCommuns(): void {
  test('une tâche menée au bout : sa réponse, et son travail commité sur sa branche', async () => {
    const run = await (await lancer('normal')).done;
    assert.equal(run.status, 'termine', run.error ?? '');
    assert.match(run.result ?? '', /^Fait\.\n\nBranche hive\/execution-\d+ : 1 commit \(dont le travail en cours, commité par Hive\)\.$/);
  });

  test('les tokens de Claude Code (tous ses modèles) comptés une fois, d’après son dernier résultat, sans coût : c’est l’abonnement', async () => {
    const run = await (await lancer('deux-resultats')).done;
    assert.equal(run.status, 'termine', run.error ?? '');
    assert.deepEqual(
      { lus: run.input_tokens, ecrits: run.output_tokens, cache: run.cache_read_tokens, misEnCache: run.cache_write_tokens, cout: run.cost_usd },
      { lus: 11, ecrits: 22, cache: 300, misEnCache: 40, cout: 0 },
    );
  });

  test('l’advisor du projet : coché, Claude Code reçoit --advisor fable (la consultation au journal) ; décoché, rien', async () => {
    const { choisirAdvisor } = await import('../src/core/projets.ts');
    const { db } = await import('../src/core/db.ts');
    const consultations = (runId: number) =>
      (db().prepare('SELECT title FROM run_events WHERE run_id = ?').all(runId) as Array<{ title: string }>).filter((e) => e.title.startsWith('Advisor')).map((e) => e.title);
    choisirAdvisor('projet', true);
    try {
      const avec = await (await lancer('normal')).done;
      assert.equal(avec.status, 'termine', avec.error ?? '');
      assert.deepEqual(consultations(avec.id), ['Advisor : Fable, consulté quand Claude Code le juge utile', 'Advisor : Claude Code consulte Fable']);
    } finally {
      choisirAdvisor('projet', false);
    }
    const sans = await (await lancer('normal')).done;
    assert.deepEqual(consultations(sans.id), []);
  });

  test('une clé API à la place de l’abonnement : arrêt tout de suite, le process ne reste pas', async () => {
    const debut = Date.now();
    const run = await (await lancer('cle-api')).done;
    assert.equal(run.status, 'erreur');
    assert.match(run.error ?? '', /clé API \(ANTHROPIC_API_KEY\)/);
    assert.ok(Date.now() - debut < 10_000);
  });

  test('« Arrêter » : Claude Code est tué, l’exécution finit arrêtée', async () => {
    const { cancelRun } = await import('../src/core/runner.ts');
    const { runId, done } = await lancer('attendre');
    setTimeout(() => cancelRun(runId), 600);
    const run = await done;
    assert.equal(run.status, 'annule');
    assert.equal(fauxEnVie(), false, 'Claude Code est mort avant que l’exécution soit déclarée finie');
  });

  test('au journal : appels d’outils et résultats typés (le détail), token masqué ; l’abonnement seulement quand il change', async () => {
    const { listEvents } = await import('../src/core/journal.ts');
    const run = await (await lancer('journal')).done;
    assert.equal(run.status, 'termine', run.error ?? '');
    const events = listEvents(run.id);
    assert.ok(events.some((e) => e.type === 'log' && e.title === 'Claude Code : Je regarde.'));
    assert.equal(events.find((e) => e.type === 'appel_outil')?.title, 'Bash : echo [secret masqué]');
    assert.deepEqual(events.find((e) => e.type === 'resultat_outil')?.data, { id: 't1', result: '[secret masqué]', isError: false });
    assert.ok(!JSON.stringify(events).includes(TOKEN));
    assert.deepEqual(
      events.filter((e) => e.title.startsWith('Abonnement')).map((e) => e.title),
      ['Abonnement : semaine 10 %', 'Abonnement : semaine 11 %'],
    );
  });

  test('le token affiché par une commande est masqué dans le résultat', async () => {
    const run = await (await lancer('secret')).done;
    assert.equal(run.status, 'termine', run.error ?? '');
    assert.ok(!(run.result ?? '').includes(TOKEN));
    assert.match(run.result ?? '', /voici \[secret masqué\]/);
  });

  test('le seuil atteint pendant le travail : arrêt prévu (pas une erreur), puis plus rien ne se lance', async () => {
    const { db } = await import('../src/core/db.ts');
    const run = await (await lancer('seuil')).done;
    assert.equal(run.status, 'termine', run.error ?? '');
    assert.match(run.result ?? '', /^Seuil atteint : la semaine de l’abonnement en est à 90 %/);
    assert.equal(fauxEnVie(), false, 'Claude Code est mort avant que l’exécution soit déclarée finie');
    const suivante = await (await lancer('normal')).done;
    assert.match(suivante.result ?? '', /^Rien lancé : la semaine/);
    db().prepare("DELETE FROM dev_settings WHERE key = 'claude-code.usage'").run();
  });
}
