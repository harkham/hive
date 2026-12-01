// Tout ce dont un agent (agents/<id>/agent.ts) ou un outil (src/tools/*.ts) a besoin, au même endroit.
import type { AgentDef, BetaMessage, ToolDef } from './core/types.ts';
import type { z as zod } from 'zod';

export { z } from 'zod';
export type {
  AgentContext,
  AgentDef,
  BetaContentBlock,
  BetaMessage,
  BetaMessageParam,
  BetaTextBlockParam,
  BetaTool,
  BetaToolResultBlockParam,
  ClaudeParams,
  Effort,
  ToolContext,
  ToolDef,
} from './core/types.ts';

export const defineAgent = (def: AgentDef): AgentDef => def;

export const defineTool = <S extends zod.ZodObject>(def: ToolDef<S>): ToolDef<S> => def;

/** Le texte d'une réponse de Claude (les blocs « text » mis bout à bout). */
export function textOf(message: BetaMessage): string {
  return message.content
    .flatMap((block) => (block.type === 'text' ? [block.text] : []))
    .join('\n')
    .trim();
}
