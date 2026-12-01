// L'outil notifier : un agent te prévient lui-même sur ton téléphone (« 3 dépenses sans catégorie cette semaine »).
// Niveau « écriture » : en simulation, rien n'est envoyé. Un toucher sur la notification ouvre le journal de
// l'exécution qui l'a envoyée.
import { sendPush } from '../core/push.ts';
import { getAgent } from '../core/registry.ts';
import { defineTool, z } from '../sdk.ts';

export const notifier = defineTool({
  name: 'notifier',
  description:
    'Envoie une notification sur le téléphone de l’utilisateur. Réserve-la à ce qui mérite son attention maintenant (une anomalie, une échéance, un résultat attendu) ; pas pour dire que tout va bien. Une ou deux phrases.',
  input: z.object({
    titre: z.string().min(1).max(80).describe('Titre court'),
    message: z.string().min(1).max(300).describe('Le message, une ou deux phrases'),
  }),
  access: 'ecriture',
  run: async ({ titre, message }, ctx) => {
    const name = getAgent(ctx.agentId)?.def?.name ?? ctx.agentId;
    const { sent } = await sendPush('agent', {
      title: `${name} : ${titre}`,
      body: message,
      url: ctx.runId ? `#/runs/${ctx.runId}` : '#/',
      tag: `agent-${ctx.agentId}-${Date.now()}`,
    });
    return sent > 0
      ? `Notification envoyée (${sent} appareil${sent > 1 ? 's' : ''}).`
      : 'Rien envoyé : aucun appareil n’accepte les messages des agents (Réglages, Notifications).';
  },
});

// L'outil demander : l'agent te pose une question et attend ta réponse (4 heures au plus), puis reprend. La question
// arrive en notification et dans « À valider ». Seulement pour une exécution qui ne bloque personne (planifiée, lancée
// à la main, après un autre agent…) : dans le chat ou pour une tâche confiée, il pose sa question dans sa réponse.
export const demander = defineTool({
  name: 'demander',
  description:
    'Pose une question à l’utilisateur et attend sa réponse (jusqu’à 4 heures) : il la reçoit en notification et répond dans « À valider ». ' +
    'Réserve-la à une décision qui lui revient ou à une information qui te manque vraiment ; propose des réponses quand c’est possible. ' +
    'Une seule question à la fois, claire et autonome (il ne voit pas ton contexte).',
  input: z.object({
    question: z.string().min(1).max(500).describe('La question, avec le contexte utile pour y répondre'),
    choix: z.array(z.string().min(1).max(80)).max(6).optional().describe('Réponses proposées (il peut aussi répondre librement)'),
  }),
  access: 'lecture',
  needsRun: true,
  run: async ({ question, choix }, ctx) => {
    if (!ctx.askUser) {
      return 'Impossible d’attendre une réponse ici (conversation, ou tâche confiée par un autre agent) : pose ta question dans ta réponse finale, et arrête-toi là.';
    }
    const answer = await ctx.askUser(question, choix ?? []);
    return answer === null
      ? 'Pas de réponse de l’utilisateur à temps : continue avec l’option la plus prudente, et dis-le dans ta réponse.'
      : `Réponse de l’utilisateur : ${answer}`;
  },
});

export const notifierTools = [notifier, demander];
