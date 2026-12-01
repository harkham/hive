// Tout ce dont un harnais (harnais/<id>/harnais.ts) ou un outil (src/tools/*.ts) a besoin, au même endroit.
import type { AnyTool, BetaMessage, BetaToolUnion, HarnessDef, ToolDef } from './core/types.ts';
import { z } from 'zod';

export { z } from 'zod';
export { ToolContent } from './core/tools.ts';
export type {
  AgentContext,
  AgentDef,
  Attachment,
  HarnessDef,
  BetaContentBlock,
  BetaContentBlockParam,
  BetaMessage,
  BetaMessageParam,
  BetaTextBlockParam,
  BetaTool,
  BetaToolUnion,
  ConversationAbout,
  ConversationApi,
  BetaToolResultBlockParam,
  ClaudeParams,
  Effort,
  ToolContext,
  ToolDef,
} from './core/types.ts';

export const defineHarness = (def: HarnessDef): HarnessDef => def;

export const defineTool = <S extends z.ZodObject>(def: ToolDef<S>): ToolDef<S> => def;

/**
 * Un outil exécuté par l'API Claude elle-même (recherche web, lecture de page) : Hive ne fait que le déclarer,
 * la définition pouvant dépendre du modèle. Le résultat arrive directement dans la réponse de Claude.
 */
export function defineServerTool(def: { name: string; description: string; definition: (model: string) => BetaToolUnion }): AnyTool {
  return {
    name: def.name,
    description: def.description,
    input: z.object({}),
    access: 'lecture',
    server: def.definition,
    run: () => {
      throw new Error(`${def.name} est exécuté par l'API Claude, pas par Hive.`);
    },
  };
}

/**
 * Le texte d'une réponse de Claude. Des blocs « text » qui se suivent sont les morceaux d'un même texte (l'API le
 * découpe autour des citations) : ils sont recollés tels quels. Un texte séparé par autre chose (une recherche web…)
 * commence un nouveau paragraphe.
 */
export function textOf(message: BetaMessage): string {
  let text = '';
  let previousWasText = false;
  for (const block of message.content) {
    if (block.type === 'text') {
      text += !previousWasText && text ? `\n\n${block.text}` : block.text;
      previousWasText = true;
    } else {
      previousWasText = false;
    }
  }
  return text.trim();
}
