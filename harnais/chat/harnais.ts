/**
 * Harnais « chat » : celui de Hive, l'agent de la page Chat.
 *
 * Ce fichier t'appartient : run() ci-dessous est toute la logique, sans rien de caché. Le nom, la description et le
 * rôle viennent de l'agent qui l'utilise (data/agents/hive/).
 *
 * Il discute avec toi depuis la page Chat : chaque message que tu envoies est une exécution, qui reçoit
 * l'historique de la conversation (ctx.conversation). Il répond lui-même quand il le peut (carnet, web) et confie
 * le reste à tes autres agents : chacun est un outil (agent_depenses…), et chaque tâche confiée est une exécution
 * de cet agent, visible dans l'Historique.
 *
 * - instructions.md (dans le dossier de l'agent) : son rôle, relu à chaque message.
 * - Lancé hors du chat (onglet Lancer, terminal), il répond à la tâche sans historique.
 */
import {
  defineHarness,
  textOf,
  type Attachment,
  type BetaContentBlockParam,
  type BetaMessage,
  type ConversationAbout,
  type BetaMessageParam,
  type BetaTextBlockParam,
} from '../../src/sdk.ts';
import { agentTools } from '../../src/tools/agents.ts';
import { carnetTools } from '../../src/tools/carnet.ts';
import { webTools } from '../../src/tools/web.ts';

const MAX_TOURS = 20;

export default defineHarness({
  name: 'Chat',
  description:
    'Une conversation : garde l’historique du chat, répond avec le carnet et le web, et confie des tâches aux autres agents.',
  // Une fonction plutôt qu'une liste : les autres agents sont relus à chaque message, un nouvel agent apparaît tout seul.
  // (La plateforme retire l'outil qui confierait une tâche à l'agent lui-même.)
  tools: () => [...carnetTools, ...webTools, ...agentTools()],
  defaults: {
    model: 'claude-opus-5-5',
    effort: 'medium',
    task: 'Présente-toi en quelques lignes : ce que tu sais faire et les agents à qui tu peux confier des tâches.',
    schedule: null,
  },

  async run(ctx) {
    // Le prompt système, mis en cache comme dans le modèle de harnais : rôle + personnalité + date + carnet. La
    // personnalité à l'écrit se règle dans Réglages (rangée dans l'état de l'agent) ; celle à l'oral arrive avec la
    // consigne vocale, sur le message.
    const ecrit = ctx.state.get<{ ecrit?: string }>('personnalite')?.ecrit?.trim();
    const personnalite = ecrit
      ? `\n\n## Ta personnalité à l'écrit\n${ecrit}\n(Elle passe avant le ton décrit plus haut. En conversation vocale, suis plutôt la consigne jointe au message.)`
      : '';
    const system: BetaTextBlockParam[] = [
      {
        type: 'text',
        text: `${ctx.instructions()}${personnalite}\n\nAujourd'hui : ${new Date().toLocaleDateString('fr-FR', { dateStyle: 'full' })}.\n\n${ctx.notes.forPrompt()}`,
        cache_control: { type: 'ephemeral' },
      },
    ];
    // La conversation jusqu'ici (vide au premier message, ou hors du chat), puis ton nouveau message : le rapport dont
    // elle parle si elle a été ouverte avec « Discuter » (tant qu'il n'est pas encore dans l'historique : le premier
    // message a pu échouer), les fichiers joints (cités par leur file_id, l'API les a déjà), puis ton texte. Ils restent
    // dans l'historique, les messages suivants peuvent donc encore s'y rapporter.
    const about = ctx.conversation?.history.length === 0 ? ctx.conversation.about : null;
    const joined = [...(about ? [reportBlock(about)] : []), ...ctx.attachments.map(attachmentBlock)];
    const message: BetaMessageParam = {
      role: 'user',
      content: joined.length === 0 ? ctx.task : [...joined, { type: 'text', text: ctx.task }],
    };
    const messages: BetaMessageParam[] = [...(ctx.conversation?.history ?? []), message];

    for (let tour = 1; tour <= MAX_TOURS; tour++) {
      const reponse = await ctx.claude({
        model: ctx.settings.model,
        max_tokens: 16000,
        system,
        tools: ctx.toolDefinitions(),
        messages,
        // Cache automatique de l'historique : d'un message à l'autre (moins de 5 minutes), la conversation déjà
        // envoyée est relue depuis le cache.
        cache_control: { type: 'ephemeral' },
        thinking: {
          type: 'adaptive',
          display: 'summarized',
          // Chaque réflexion est liée au prompt système et aux outils de la requête qui l'a produite. Ici, ils changent
          // d'un message à l'autre (date, carnet, nouveaux agents) : l'API refuserait alors l'historique (erreur 400 sur
          // les comptes récents). On lui demande plutôt d'écarter les réflexions devenues invalides ; le texte et les
          // résultats d'outils restent.
          block_binding: { prefix_mismatch_behavior: 'drop_block' },
        },
        output_config: { effort: ctx.settings.effort },
        ...(ctx.settings.model.includes('haiku')
          ? { betas: ['thinking-binding-controls-2026-08-01'] }
          : { betas: ['thinking-binding-controls-2026-08-01', 'server-side-fallback-2026-07-01'], fallbacks: 'default' as const }),
      });

      messages.push({ role: 'assistant', content: reponse.content });

      switch (reponse.stop_reason) {
        case 'tool_use':
          // Outils à nous (carnet, autres agents). Les recherches web, elles, sont déjà faites par l'API.
          messages.push({ role: 'user', content: await ctx.runTools(reponse.content) });
          continue;
        case 'pause_turn':
          // L'API a mis en pause un long travail côté serveur (recherches web) : on renvoie tel quel pour qu'il continue.
          continue;
        case 'refusal':
          throw new Error(`Demande refusée par le modèle : ${reponse.stop_details?.explanation ?? 'sans explication'}`);
        case 'max_tokens':
          throw new Error('Réponse coupée : max_tokens atteint.');
        default:
          // On garde toute la conversation (réflexions et résultats d'outils compris) pour ton prochain message.
          // Rien n'est gardé si on arrive ici en erreur : tu peux renvoyer ton message.
          ctx.conversation?.save(messages);
          return withSources(reponse);
      }
    }
    throw new Error(`Arrêt après ${MAX_TOURS} tours sans réponse finale.`);
  },
});

/** Le rapport d'un agent (le résultat d'une exécution), joint comme un document texte : son titre dit d'où il vient. */
function reportBlock(about: ConversationAbout): BetaContentBlockParam {
  const date = new Date(about.startedAt).toLocaleString('fr-FR', { dateStyle: 'full', timeStyle: 'short' });
  return {
    type: 'document',
    source: { type: 'text', media_type: 'text/plain', data: about.report },
    title: `Rapport de ${about.agentName} (exécution n°${about.runId})`,
    context: `Produit le ${date}, pour la tâche : ${about.task}`,
  };
}

/** Un fichier joint, tel que l'API le lit : une image, ou un document (PDF, texte) qui porte son nom. */
function attachmentBlock(file: Attachment): BetaContentBlockParam {
  return file.kind === 'image'
    ? { type: 'image', source: { type: 'file', file_id: file.fileId } }
    : { type: 'document', source: { type: 'file', file_id: file.fileId }, title: file.name };
}

/** Le texte de la réponse, suivi des pages web citées (les citations que l'API attache au texte). */
function withSources(reponse: BetaMessage): string {
  const sources = new Map<string, string>();
  for (const block of reponse.content) {
    if (block.type !== 'text') continue;
    for (const citation of block.citations ?? []) {
      if ('url' in citation && citation.url) sources.set(citation.url, ('title' in citation && citation.title) || citation.url);
    }
  }
  const text = textOf(reponse);
  if (sources.size === 0) return text;
  return `${text}\n\nSources :\n${[...sources].map(([url, title]) => `- [${title}](${url})`).join('\n')}`;
}
