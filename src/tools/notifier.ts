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

export const notifierTools = [notifier];
