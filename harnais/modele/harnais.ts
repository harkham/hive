/**
 * Harnais « modèle » : la boucle standard d'un agent.
 *
 * Ce fichier t'appartient : run() ci-dessous est toute la logique, sans rien de caché.
 * La plateforme fournit seulement le contexte `ctx` (appel à Claude enregistré, outils, carnet, état, journal).
 * Il est partagé : chaque agent qui l'a choisi (Carnet, ceux créés sur le site) tourne avec lui, avec son propre nom,
 * sa description et son rôle (data/agents/<id>/). Le modifier change le comportement de tous ces agents.
 * Pour une boucle sur mesure : `npm run nouveau-harnais -- <id> "<Nom>"` en fait une copie, à choisir pour un agent.
 *
 * - instructions.md (dans le dossier de l'agent) : son rôle, relu à chaque exécution (pas besoin de redémarrer).
 * - Déboguer : `npm run agent:debug -- carnet "tâche"`, puis attache le débogueur et pose un point d'arrêt ici.
 *   Ou dans l'interface : chaque exécution montre la requête exacte envoyée à Claude et sa réponse.
 * - Tester sans risque : case « Simulation » dans l'interface, ou `npm run agent -- carnet --simulation "…"`.
 */
import { defineHarness, textOf, type BetaMessageParam, type BetaTextBlockParam } from '../../src/sdk.ts';
import { carnetTools } from '../../src/tools/carnet.ts';

const MAX_TOURS = 15;

export default defineHarness({
  name: 'Modèle',
  description: 'La boucle standard : le rôle et le carnet dans le prompt, les outils de l’agent, jusqu’à 15 tours.',
  tools: [...carnetTools],
  defaults: {
    model: 'claude-opus-5-5',
    effort: 'medium',
    task: 'Fais ton travail habituel.',
    schedule: null, // ex. '0 8 * * *' : tous les jours à 8 h (à activer dans Réglages)
  },

  async run(ctx) {
    // Le prompt système : le rôle (instructions.md) + le carnet (notes épinglées en entier, titres des autres).
    // Il ne change pas pendant l'exécution, alors on le met en cache : le point de cache (cache_control) sur son
    // dernier bloc couvre aussi la liste des outils, envoyée avant lui. Aux tours suivants, l'API relit les deux
    // depuis le cache pour une fraction du prix (le cache dure 5 minutes, prolongé à chaque lecture).
    const system: BetaTextBlockParam[] = [
      {
        type: 'text',
        text: `${ctx.instructions()}\n\nAujourd'hui : ${new Date().toLocaleDateString('fr-FR', { dateStyle: 'full' })}.\n\n${ctx.notes.forPrompt()}`,
        cache_control: { type: 'ephemeral' },
      },
    ];
    const messages: BetaMessageParam[] = [{ role: 'user', content: ctx.task }];

    for (let tour = 1; tour <= MAX_TOURS; tour++) {
      const reponse = await ctx.claude({
        model: ctx.settings.model,
        max_tokens: 16000,
        system,
        tools: ctx.toolDefinitions(),
        messages,
        // Cache automatique : un second point de cache suit la fin de l'historique, qui s'allonge à chaque tour.
        // Le tour suivant relit donc tout ce qui précède depuis le cache. Les tokens lus depuis le cache sont
        // affichés dans le journal de chaque tour.
        cache_control: { type: 'ephemeral' },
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
