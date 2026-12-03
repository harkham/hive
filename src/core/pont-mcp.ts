// Le pont entre Claude Code et les outils de Hive. Pendant une exécution du harnais « Claude Code », Hive ouvre un
// serveur MCP réservé à cette exécution (route /mcp/execution, src/api-dev.ts) : Claude Code y trouve les outils
// activés pour l'agent (carnet, mail, serveurs…), sous le nom mcp__hive__<outil>.
//
// Chaque appel passe par ctx.runTools, exactement comme pour un agent du harnais modèle : niveaux d'accès, « avec ton
// accord », simulation et journal s'appliquent. Le pont s'ouvre avec un secret propre à l'exécution et se ferme avec
// elle : aucune session de Hive n'est nécessaire, et aucune autre exécution n'est atteignable avec ce secret.
import crypto from 'node:crypto';
import type { AgentContext, BetaToolResultBlockParam } from './types.ts';

export interface OutilPont {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface Pont {
  runId: number;
  outils: OutilPont[];
  executer(name: string, input: unknown): Promise<BetaToolResultBlockParam>;
}

const ponts = new Map<string, Pont>();
let adresse: string | null = null;

/** Appelé par le serveur une fois à l'écoute : sans lui (npm run agent), pas de pont. */
export function definirAdressePont(base: string): void {
  adresse = `${base.replace(/\/$/, '')}/mcp/execution`;
}

/** Les outils de l'agent que Claude Code peut appeler : ceux exécutés par Hive (pas ceux de l'API, comme le web). */
export function outilsPont(ctx: AgentContext): OutilPont[] {
  return ctx
    .toolDefinitions()
    .filter((d): d is Extract<typeof d, { input_schema: unknown }> => 'input_schema' in d && typeof d.name === 'string')
    .map((d) => ({ name: d.name, description: d.description ?? '', inputSchema: d.input_schema as Record<string, unknown> }));
}

/**
 * Ouvre le pont d'une exécution. null si Hive ne tourne pas en serveur, ou si l'agent n'a aucun outil à partager.
 * fermer() doit être appelé à la fin de l'exécution.
 */
export function ouvrirPont(
  ctx: AgentContext,
  masquer: (texte: string) => string = (t) => t,
): { url: string; secret: string; outils: OutilPont[]; fermer(): void; occupe(): boolean } | null {
  const outils = outilsPont(ctx);
  if (!adresse || outils.length === 0) return null;
  const secret = crypto.randomBytes(32).toString('base64url');
  let n = 0;
  // Les appels en cours : un outil peut attendre ta réponse longtemps (une commande « avec ton accord »), ce n'est pas
  // de l'inactivité de Claude Code.
  let enCours = 0;
  ponts.set(secret, {
    runId: ctx.run.id,
    outils,
    async executer(name, input) {
      if (!outils.some((o) => o.name === name)) throw new Error(`Outil inconnu : ${name}`);
      // Un secret dans les paramètres (Claude Code a recopié son environnement) : masqué avant le journal et l'outil.
      const propre = JSON.parse(masquer(JSON.stringify(input ?? {})));
      enCours++;
      try {
        const [result] = await ctx.runTools([{ type: 'tool_use', id: `toolu_hive_${ctx.run.id}_${++n}`, name, input: propre } as never]);
        return result!;
      } finally {
        enCours--;
      }
    },
  });
  return { url: adresse, secret, outils, fermer: () => ponts.delete(secret), occupe: () => enCours > 0 };
}

/** Le pont que désigne l'en-tête Authorization (Bearer <secret>), s'il est encore ouvert. */
export function pontPour(authorization: string | undefined): Pont | undefined {
  const secret = authorization?.match(/^Bearer\s+(\S+)$/)?.[1];
  if (!secret) return undefined;
  // Comparaison à temps constant : le secret ne se devine pas caractère par caractère.
  const recu = Buffer.from(secret);
  for (const [known, pont] of ponts) {
    const attendu = Buffer.from(known);
    if (attendu.length === recu.length && crypto.timingSafeEqual(attendu, recu)) return pont;
  }
  return undefined;
}

/** Un résultat d'outil de Hive, au format MCP : le texte, et les images telles quelles. */
export function contenuMcp(result: BetaToolResultBlockParam): { content: Array<Record<string, unknown>>; isError: boolean } {
  const blocks = typeof result.content === 'string' ? [{ type: 'text', text: result.content }] : (result.content ?? []);
  const content = (blocks as Array<Record<string, any>>).map((block) => {
    if (block.type === 'text') return { type: 'text', text: String(block.text ?? '') };
    if (block.type === 'image' && block.source?.type === 'base64') return { type: 'image', data: block.source.data, mimeType: block.source.media_type };
    return { type: 'text', text: `[${block.type} non transmis à Claude Code]` };
  });
  return { content: content.length ? content : [{ type: 'text', text: '(vide)' }], isError: Boolean(result.is_error) };
}
