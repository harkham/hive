// Lancer un agent depuis le terminal, avec le journal affiché en direct. Pratique pour déboguer un harnais :
//   npm run agent -- carnet "Que sais-tu de moi ?"
//   npm run agent -- carnet --simulation "Fais le ménage dans le carnet"
//   npm run agent:debug -- carnet "…"   puis attache le débogueur (WebStorm, VS Code, chrome://inspect)
// L'exécution est enregistrée comme les autres : elle apparaît dans l'interface.
import { parseArgs } from 'node:util';
import { db } from './core/db.ts';
import { closeAllClients } from './core/mcp.ts';
import { journalBus, type RunEvent } from './core/journal.ts';
import { listAgents, loadAgents } from './core/registry.ts';
import { startRun } from './core/runner.ts';

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { simulation: { type: 'boolean', short: 's' }, detail: { type: 'boolean', short: 'd' } },
});
const [agentId, ...taskWords] = positionals;

db();
await loadAgents();

if (!agentId) {
  console.log('Usage : npm run agent -- <agent> [--simulation] [--detail] "tâche"\n\nAgents :');
  for (const agent of listAgents()) console.log(`  ${agent.id.padEnd(16)} ${agent.def?.description ?? `⚠ ${agent.error?.split('\n')[0]}`}`);
  process.exit(0);
}

const COLORS: Partial<Record<RunEvent['type'], string>> = {
  requete_claude: '\x1b[36m',
  reponse_claude: '\x1b[35m',
  appel_outil: '\x1b[33m',
  resultat_outil: '\x1b[33m',
  validation: '\x1b[34m',
  erreur: '\x1b[31m',
  fin: '\x1b[32m',
};

journalBus.on('event', (event) => {
  const color = COLORS[event.type] ?? '\x1b[90m';
  console.log(`${color}● ${event.title}\x1b[0m`);
  const data = event.data as Record<string, unknown> | undefined;
  if (event.type === 'reponse_claude' && Array.isArray(data?.content)) {
    for (const block of data.content as Array<Record<string, unknown>>) {
      if (block.type === 'thinking' && block.thinking) console.log(`  \x1b[90m(réflexion) ${String(block.thinking).trim()}\x1b[0m`);
      if (block.type === 'text') console.log(`  ${String(block.text).trim()}`);
      if (block.type === 'tool_use') console.log(`  → ${block.name} ${JSON.stringify(block.input)}`);
    }
  } else if (event.type === 'resultat_outil') {
    console.log(`  ${String(data?.result).slice(0, 500).replaceAll('\n', '\n  ')}`);
  } else if (values.detail && data !== undefined && event.type !== 'requete_claude') {
    console.log(`  ${JSON.stringify(data, null, 2).replaceAll('\n', '\n  ')}`);
  }
});

const { runId, done } = startRun(agentId, { trigger: 'cli', task: taskWords.join(' '), dryRun: values.simulation });
const run = await done;
console.log(
  `\nExécution n°${runId} : ${run.status}, ${run.input_tokens + run.cache_read_tokens} tokens en entrée, ${run.output_tokens} en sortie, ~${run.cost_usd.toFixed(4)} $`,
);
if (run.result) console.log(`\n${run.result}`);
await closeAllClients();
db().close();
process.exit(run.status === 'termine' ? 0 : 1);
