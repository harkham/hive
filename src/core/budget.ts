// Plafond de dépenses par agent : au-delà d'un montant par mois (Réglages de l'agent), il ne travaille plus jusqu'au
// 1er du mois suivant. Vérifié avant chaque requête à Claude (une exécution en cours s'arrête aussi : au plus une
// requête de dépassement), et avant chaque lancement automatique (qui n'est alors pas créé). Une notification par agent
// et par mois.
import { notify } from './push.ts';
import type { ReadyAgent } from './registry.ts';
import { agentMonthCost, monthStart } from './runs.ts';
import { getSettings } from './settings.ts';

export interface BudgetStatus {
  spent: number;
  budget: number | null;
  over: boolean;
}

export function budgetStatus(agent: ReadyAgent): BudgetStatus {
  const budget = getSettings(agent).monthlyBudget;
  const spent = agentMonthCost(agent.id);
  return { spent, budget, over: budget !== null && spent >= budget };
}

const dollars = (n: number) => `${n.toFixed(2).replace('.', ',')} $`;

export function budgetMessage(status: BudgetStatus): string {
  return `Plafond mensuel atteint : ${dollars(status.spent)} dépensés ce mois-ci, pour un plafond de ${dollars(status.budget ?? 0)}. Relève-le dans les réglages de l’agent, ou attends le 1er du mois.`;
}

/** Le mois déjà signalé pour chaque agent : une seule notification par mois (de nouveau après un redémarrage). */
const notified = new Map<string, string>();

/** L'agent a atteint son plafond : prévenir une fois dans le mois. Renvoie le message à afficher. */
export function budgetReached(agent: ReadyAgent, status: BudgetStatus): string {
  const message = budgetMessage(status);
  const month = monthStart();
  if (notified.get(agent.id) !== month) {
    notified.set(agent.id, month);
    notify('erreur', { title: `${agent.def.name} : plafond atteint`, body: message, url: `#/agents/${agent.id}/reglages`, tag: `plafond-${agent.id}` });
  }
  return message;
}
