/**
 * Harnais de l'agent « Carnet ».
 *
 * Ce fichier t'appartient : run() ci-dessous est toute la logique de l'agent, sans rien de caché.
 * La plateforme fournit seulement le contexte `ctx` (appel à Claude enregistré, outils, carnet, état, journal).
 *
 * - instructions.md : le rôle de l'agent, relu à chaque exécution (pas besoin de redémarrer).
 * - Déboguer : `npm run agent:debug -- carnet "tâche"`, puis attache le débogueur et pose un point d'arrêt ici.
 *   Ou dans l'interface : chaque exécution montre la requête exacte envoyée à Claude et sa réponse.
 * - Tester sans risque : case « Simulation » dans l'interface, ou `npm run agent -- carnet --simulation "…"`.
 */
import { defineAgent, textOf, type BetaMessageParam } from '../../src/sdk.ts';
import { carnetTools } from '../../src/tools/carnet.ts';

const MAX_TOURS = 15;

export default defineAgent({
  name: 'Carnet',
  description: 'Gère le carnet de notes : répond à partir de ce qui y est noté, ajoute les informations qu\'on lui donne et propose de le ranger (doublons, notes obsolètes).',
  tools: [...carnetTools],
  defaults: {
    model: 'claude-opus-5-5',
    effort: 'medium',
    task: 'Relis le carnet et propose du rangement : doublons à fusionner, notes obsolètes ou contradictoires. Ne supprime que ce qui est clairement inutile.',
    schedule: null, // ex. '0 8 * * *' : tous les jours à 8 h (à activer dans Réglages)
  },

  async run(ctx) {
    // Le prompt système : le rôle (instructions.md) + le carnet (notes globales et notes de cet agent).
    const system = `${ctx.instructions()}\n\nAujourd'hui : ${new Date().toLocaleDateString('fr-FR', { dateStyle: 'full' })}.\n\n${ctx.notes.forPrompt()}`;
    const messages: BetaMessageParam[] = [{ role: 'user', content: ctx.task }];

    for (let tour = 1; tour <= MAX_TOURS; tour++) {
      const reponse = await ctx.claude({
        model: ctx.settings.model,
        max_tokens: 16000,
        system,
        tools: ctx.toolDefinitions(),
        messages,
        // Réflexion adaptative, avec un résumé lisible dans le journal (utile pour déboguer).
        thinking: { type: 'adaptive', display: 'summarized' },
        output_config: { effort: ctx.settings.effort },
        // Si les filtres de sécurité refusent la demande, l'API relance sur un modèle de secours (pas proposé pour Haiku).
        ...(ctx.settings.model.includes('haiku')
          ? {}
          : { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const }),
      });

      // La réponse complète (réflexion comprise) repart dans l'historique : l'API en a besoin au tour suivant.
      messages.push({ role: 'assistant', content: reponse.content });

      switch (reponse.stop_reason) {
        case 'tool_use':
          // Claude veut utiliser des outils : on les exécute et on lui renvoie les résultats.
          messages.push({ role: 'user', content: await ctx.runTools(reponse.content) });
          continue;
        case 'pause_turn':
          continue;
        case 'refusal':
          throw new Error(`Demande refusée par le modèle : ${reponse.stop_details?.explanation ?? 'sans explication'}`);
        case 'max_tokens':
          throw new Error('Réponse coupée : max_tokens atteint.');
        default:
          return textOf(reponse);
      }
    }
    throw new Error(`Arrêt après ${MAX_TOURS} tours sans réponse finale.`);
  },
});
