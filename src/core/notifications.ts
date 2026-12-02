// Quand prévenir ton téléphone. On écoute le journal des exécutions (journalBus) plutôt que de semer des appels dans
// le code : une action mise « À valider », une réponse de Hive pendant que tu es ailleurs, un agent planifié en erreur.
// L'outil notifier (src/tools/notifier.ts) permet en plus à un agent de te prévenir lui-même.
import { countPendingApprovals, getApproval } from './approvals.ts';
import { journalBus, type RunEvent } from './journal.ts';
import { notify } from './push.ts';
import { getAgent } from './registry.ts';
import { getRun } from './runs.ts';

const agentName = (id: string) => getAgent(id)?.def?.name ?? id;

// Les conversations ouvertes à l'écran : la page Chat le signale à chaque rafraîchissement, tant qu'elle est visible.
// Une réponse arrivée pendant que tu la regardes n'a pas besoin de notification.
const viewed = new Map<number, number>();
const VIEW_WINDOW_MS = 4000;
export function markConversationViewed(id: number): void {
  viewed.set(id, Date.now());
}
const isViewed = (id: number) => Date.now() - (viewed.get(id) ?? 0) < VIEW_WINDOW_MS;

/** Un extrait lisible d'un texte en Markdown, pour le corps d'une notification. */
export function excerpt(text: string, max = 160): string {
  const plain = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[*_`#>|]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return plain.length > max ? `${plain.slice(0, max - 1)}…` : plain;
}

function onEvent(event: RunEvent): void {
  const data = (event.data ?? {}) as Record<string, unknown>;

  // Une action attend ta décision. Une seule notification pour toutes (même tag) : elle donne le nombre en attente.
  if (event.type === 'validation' && typeof data.approvalId === 'number') {
    const approval = getApproval(data.approvalId);
    if (!approval) return;
    const pending = countPendingApprovals();
    notify('validation', {
      title: pending > 1 ? `${pending} actions attendent ta décision` : `${agentName(approval.agent_id)} attend ta décision`,
      body: approval.summary ?? approval.tool,
      url: '#/validations',
      tag: 'validations',
    });
    return;
  }

  if (event.type !== 'fin' && event.type !== 'erreur') return;
  const run = getRun(event.run_id);
  if (!run) return;

  // Hive a répondu (ou échoué) dans une conversation que tu ne regardes pas.
  if (run.trigger === 'chat' && run.conversation_id !== null && !isViewed(run.conversation_id)) {
    const ok = run.status === 'termine';
    notify('chat', {
      title: ok ? `${agentName(run.agent_id)} a répondu` : `${agentName(run.agent_id)} n’a pas pu répondre`,
      body: excerpt((ok ? run.result : run.error) ?? '') || excerpt(run.task),
      url: `#/chat/${run.conversation_id}`,
      tag: `chat-${run.conversation_id}`,
    });
    return;
  }

  // Un agent lancé tout seul (planification, nouveauté, appel externe) a échoué : personne ne l'a vu. (L'échec d'une étape
  // de scénario est signalé une fois, pour le scénario : src/core/scenarios.ts.)
  if (['planifie', 'nouveaute', 'webhook'].includes(run.trigger) && run.status === 'erreur') {
    notify('erreur', {
      title: `${agentName(run.agent_id)} : erreur`,
      body: excerpt(run.error ?? 'Erreur inconnue'),
      url: `#/runs/${run.id}`,
      tag: `run-${run.id}`,
    });
  }
}

let started = false;
export function startNotifications(): void {
  if (started) return;
  started = true;
  journalBus.on('event', (event) => {
    try {
      onEvent(event);
    } catch (error) {
      console.error('[notifications]', error);
    }
  });
}
