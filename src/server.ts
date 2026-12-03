// Point d'entrée du serveur : API + interface (web/dist une fois construite) + planification.
import { buildApp } from './app.ts';
import { config } from './config.ts';
import { db } from './core/db.ts';
import { closeAllClients } from './core/mcp.ts';
import { startSync, syncIfStale } from './core/mcp-registry.ts';
import { Cron } from 'croner';
import { listAgents, loadAgents } from './core/registry.ts';
import { startNotifications } from './core/notifications.ts';
import { markInterruptedRuns } from './core/runs.ts';
import { markInterruptedScenarioRuns } from './core/scenarios.ts';
import { purgeSettledFiles } from './core/run-files.ts';
import { expireOrphanQuestions } from './core/questions.ts';
import { refreshSchedules } from './core/scheduler.ts';
import { startBackups } from './core/backup.ts';
import { ensureSetupCode } from './core/auth.ts';
import { definirAdressePont } from './core/pont-mcp.ts';

db();
markInterruptedRuns();
markInterruptedScenarioRuns();
// Les fichiers des exécutions coupées par le redémarrage : effacés, sauf si une demande d'accord les attend encore (ou,
// pour un scénario, pendant les 24 heures où on peut le reprendre). Puis chaque heure, pour ceux dont ce délai est passé.
purgeSettledFiles();
new Cron('17 * * * *', { protect: true }, () => purgeSettledFiles());
// Les questions restées sans réponse : le redémarrage a coupé l'exécution qui les attendait.
expireOrphanQuestions();
await loadAgents();
// Prévenir ton téléphone : actions à valider, réponses du chat, erreurs des agents planifiés.
startNotifications();
refreshSchedules();
// Index du registre MCP : au démarrage s'il a plus d'un jour, puis chaque nuit à 4 h.
syncIfStale();
new Cron('0 4 * * *', { timezone: config.timezone, protect: true }, () => void startSync());
// Sauvegarde dans ton Google Drive chaque nuit à 3 h, si un dossier est choisi dans Réglages.
startBackups();
// Pas encore de mot de passe : le code de première connexion, dans les journaux du serveur.
ensureSetupCode();

const app = await buildApp();

await app.listen({ port: config.port, host: config.host });
// Le pont des exécutions Claude Code vers les outils de Hive : Claude Code tourne sur la même machine.
definirAdressePont(`http://${['0.0.0.0', '::'].includes(config.host) ? '127.0.0.1' : config.host}:${config.port}`);
const agents = listAgents();
console.log(
  `Hive : http://${config.host}:${config.port}  (${agents.length} agent(s) : ${agents.map((a) => a.id + (a.error ? ' ⚠' : '')).join(', ') || 'aucun'})`,
);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, async () => {
    await app.close();
    await closeAllClients(); // arrête aussi les serveurs MCP locaux (stdio)
    db().close();
    process.exit(0);
  });
}
