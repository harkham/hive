// Prix en dollars par million de tokens (tarifs publics de l'API Claude, novembre 2026).
// Sert seulement à afficher une estimation : la facture fait foi sur https://platform.claude.com.
const PRICES: Record<string, { input: number; output: number; cacheRead: number }> = {
  'claude-fable-5-2': { input: 8, output: 40, cacheRead: 0.2 },
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2 },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheRead: 0.01 },
};

/** Modèles proposés dans les réglages des agents. */
export const MODELS = Object.keys(PRICES);

export interface Usage {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
  server_tool_use?: { web_search_requests?: number | null } | null;
}

/** Recherche web : 10 $ les 1 000 (la lecture de page, elle, ne coûte que ses tokens). */
const WEB_SEARCH_USD = 0.01;

export function costUsd(model: string, usage: Usage): number {
  const price = PRICES[model] ?? PRICES['claude-opus-5-5']!;
  const cacheRead = usage.cache_read_input_tokens ?? 0;
  const cacheWrite = usage.cache_creation_input_tokens ?? 0;
  return (
    (usage.input_tokens * price.input +
      usage.output_tokens * price.output +
      cacheRead * price.cacheRead +
      cacheWrite * price.input * 1.25) /
      1_000_000 +
    (usage.server_tool_use?.web_search_requests ?? 0) * WEB_SEARCH_USD
  );
}
