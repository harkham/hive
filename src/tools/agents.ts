// Les autres agents, utilisables comme outils : le chat principal (ou tout agent qui les déclare) peut leur confier
// une tâche et recevoir leur réponse.
//
// Chaque tâche confiée est une exécution normale de l'agent appelé (lancée par « un autre agent »), visible dans
// l'Historique avec son journal et rattachée à l'exécution qui l'a demandée. L'agent appelé garde ses propres
// outils, son carnet et ses niveaux d'accès : ses actions « avec ton accord » arrivent dans « À valider », comme
// d'habitude, et l'appelant ne reçoit que sa réponse finale.
import { listAgents, type ReadyAgent } from '../core/registry.ts';
import type { AnyTool } from '../core/types.ts';
import { defineTool, z } from '../sdk.ts';

/** Un outil par agent chargé (sauf ceux de `except`), nommé agent_<id>. */
export function agentTools(options: { except?: string[] } = {}): AnyTool[] {
  const except = new Set(options.except ?? []);
  return listAgents()
    .filter((agent): agent is ReadyAgent => !!agent.def && !except.has(agent.id))
    .map((agent) =>
      defineTool({
        name: `agent_${agent.id.replaceAll('-', '_')}`,
        // Ce que lit Claude pour choisir à qui confier une tâche : la description de l'agent compte.
        description: [
          `Confie une tâche à l'agent « ${agent.def.name} » et renvoie sa réponse finale.`,
          `Son rôle : ${agent.def.description}`,
          'Il ne voit pas cette conversation : mets dans la tâche tout le contexte utile. Il peut mettre plusieurs minutes.',
        ].join('\n\n'),
        input: z.object({ tache: z.string().min(1).describe('Ce que tu lui demandes, avec le contexte nécessaire') }),
        // « lecture » : confier une tâche ne modifie rien en soi. C'est l'agent appelé qui applique ses propres niveaux
        // d'accès, et la simulation se transmet (en simulation, il ne modifie rien non plus).
        access: 'lecture',
        // Jamais « avec ton accord » : acceptée plus tard, la tâche n'aurait plus d'exécution à qui rendre sa réponse.
        needsRun: true,
        run: async ({ tache }, ctx) => {
          if (!ctx.delegate) throw new Error('Impossible de confier une tâche à un autre agent ici.');
          const run = await ctx.delegate(agent.id, tache);
          if (run.status === 'termine') return run.result || '(terminé, sans réponse écrite)';
          throw new Error(`${agent.def.name} n'a pas terminé (${run.status}) : ${run.error ?? 'sans détail'}`);
        },
      }),
    );
}
