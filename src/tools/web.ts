// Le web : chercher et lire des pages. Ce sont des outils « serveur » : c'est l'API Claude qui fait la recherche
// et lit la page, et le résultat arrive directement dans la réponse de Claude. Hive n'appelle aucun site (rien à
// ouvrir dans la NetworkPolicy du serveur) et n'a rien à exécuter.
//
// Coût : 10 $ les 1 000 recherches (1 centime chacune), plus les tokens des résultats lus. La lecture d'une page
// n'est pas facturée en plus de ses tokens.
// Sécurité : web_fetch ne lit que des adresses déjà présentes dans la conversation (données par toi ou trouvées par
// une recherche). Une page peut contenir des consignes piégées : un agent qui lit le web garde ses actions sensibles
// « avec ton accord ».
import { defineServerTool, type BetaToolUnion } from '../sdk.ts';

// Les versions à « filtrage dynamique » (Claude trie les résultats avec un peu de code avant de les lire : plus
// précis, moins de tokens) existent sur Opus, Sonnet et Fable. Haiku garde les versions de base.
const dynamicFiltering = (model: string) => !model.includes('haiku');

export const webSearch = defineServerTool({
  name: 'web_search',
  description: 'Recherche sur le web, exécutée par l’API Claude (au plus 5 recherches par requête, 1 centime chacune).',
  definition: (model): BetaToolUnion =>
    dynamicFiltering(model)
      ? { type: 'web_search_20260209', name: 'web_search', max_uses: 5 }
      : { type: 'web_search_20250305', name: 'web_search', max_uses: 5 },
});

export const webFetch = defineServerTool({
  name: 'web_fetch',
  description:
    'Lit une page web ou un PDF dont l’adresse figure déjà dans la conversation, exécutée par l’API Claude (au plus 10 pages par requête, 20 000 tokens par page).',
  definition: (model): BetaToolUnion =>
    dynamicFiltering(model)
      ? { type: 'web_fetch_20260209', name: 'web_fetch', max_uses: 10, max_content_tokens: 20_000 }
      : { type: 'web_fetch_20250910', name: 'web_fetch', max_uses: 10, max_content_tokens: 20_000 },
});

export const webTools = [webSearch, webFetch];
