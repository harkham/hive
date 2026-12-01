// Le catalogue d'outils : une sélection vérifiée, et la recherche dans le registre officiel MCP.
// Le registre est un annuaire ouvert : n'importe qui peut y publier, y compris des intermédiaires qui verraient passer
// tes jetons (ex. un faux « github-mcp-server » qui relaie vers un proxy). D'où la sélection, et les avertissements.

/** Un réglage à fournir à l'installation : en-tête HTTP (serveur distant) ou variable d'environnement (serveur local). */
export interface InstallField {
  name: string;
  label: string;
  secret: boolean;
  required: boolean;
  placeholder?: string;
  default?: string;
  /** Pour un en-tête : forme de la valeur, {{value}} étant remplacé par ce que tu saisis (ex. « Bearer {{value}} »). */
  format?: string;
}

export type InstallSpec =
  | { transport: 'http'; url: string; headers: InstallField[] }
  | { transport: 'stdio'; command: string; args: string[]; env: InstallField[] };

export interface CatalogEntry {
  id: string;
  name: string;
  description: string;
  publisher: string;
  homepage?: string;
  /** Intégré à Hive (paquet de src/tools) ou serveur MCP. */
  kind: 'integre' | 'mcp';
  verified: boolean;
  install?: InstallSpec;
  /** Pour une entrée du registre qu'on ne sait pas installer ici (Python, Docker…). */
  unsupported?: string;
  notes?: string;
}

export const curated: CatalogEntry[] = [
  {
    id: 'carnet',
    name: 'Carnet',
    description: 'Chercher, lire et écrire dans le carnet de Hive.',
    publisher: 'Hive',
    kind: 'integre',
    verified: true,
  },
  {
    id: 'web',
    name: 'Web',
    description: 'Chercher sur le web et lire des pages, sans rien installer : c’est l’API Claude qui s’en charge (1 centime par recherche).',
    publisher: 'Anthropic',
    kind: 'integre',
    verified: true,
  },
  {
    id: 'notifications',
    name: 'Notifications',
    description: 'Un agent te prévient lui-même sur ton téléphone. À activer d’abord dans Réglages, sur le téléphone.',
    publisher: 'Hive',
    kind: 'integre',
    verified: true,
  },
  {
    id: 'google-drive',
    name: 'Google Drive',
    description: 'Chercher et lire tes fichiers Drive, créer des Google Docs. Sans intermédiaire : ton propre accès OAuth Google.',
    publisher: 'Hive',
    kind: 'integre',
    verified: true,
  },
  {
    id: 'actual-budget',
    name: 'Actual Budget',
    description: 'Ton budget Actual : comptes, transactions, catégories, règles, rapports. En lecture seule par défaut.',
    publisher: 's-stefanov (communauté)',
    homepage: 'https://github.com/s-stefanov/actual-mcp',
    kind: 'mcp',
    verified: true,
    install: {
      transport: 'stdio',
      command: 'npx',
      args: ['-y', 'actual-mcp@1.15.1'],
      env: [
        { name: 'ACTUAL_SERVER_URL', label: 'Adresse du serveur Actual', secret: false, required: true, placeholder: 'https://budget.exemple.fr' },
        { name: 'ACTUAL_PASSWORD', label: 'Mot de passe du serveur Actual', secret: true, required: true },
        {
          name: 'ACTUAL_BUDGET_SYNC_ID',
          label: 'Identifiant du budget (Réglages → Avancé → Sync ID)',
          secret: false,
          required: false,
        },
        {
          name: 'ACTUAL_BUDGET_ENCRYPTION_PASSWORD',
          label: 'Mot de passe de chiffrement du budget, s’il est chiffré',
          secret: true,
          required: false,
        },
        { name: 'ACTUAL_DATA_DIR', label: 'Dossier de cache local', secret: false, required: true, default: '{{data}}/mcp/actual-budget' },
      ],
    },
    notes: 'Pour autoriser les modifications, ajoute l’argument --enable-write (puis garde ces outils « avec ton accord »).',
  },
  {
    id: 'github',
    name: 'GitHub',
    description: 'Dépôts, tickets, pull requests, recherche de code. Serveur officiel hébergé par GitHub.',
    publisher: 'GitHub',
    homepage: 'https://github.com/github/github-mcp-server',
    kind: 'mcp',
    verified: true,
    install: {
      transport: 'http',
      url: 'https://api.githubcopilot.com/mcp/',
      headers: [
        {
          name: 'Authorization',
          label: 'Jeton d’accès personnel GitHub (fine-grained, droits minimaux)',
          secret: true,
          required: true,
          format: 'Bearer {{value}}',
        },
      ],
    },
  },
  {
    id: 'fichiers',
    name: 'Fichiers',
    description: 'Un dossier de travail pour tes agents : lire, écrire, chercher des fichiers. Limité au dossier indiqué.',
    publisher: 'Model Context Protocol (référence)',
    homepage: 'https://github.com/modelcontextprotocol/servers/tree/main/src/filesystem',
    kind: 'mcp',
    verified: true,
    install: {
      transport: 'stdio',
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-filesystem@2.4.1', '{{data}}/fichiers'],
      env: [],
    },
  },
  {
    id: 'demo-mcp',
    name: 'Démo MCP',
    description: 'Serveur de démonstration du protocole (outils d’exemple). Pour vérifier que l’installation MCP fonctionne.',
    publisher: 'Model Context Protocol (référence)',
    homepage: 'https://github.com/modelcontextprotocol/servers/tree/main/src/everything',
    kind: 'mcp',
    verified: true,
    install: { transport: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-everything@2.4.0'], env: [] },
  },
];

// ---- Registre officiel MCP (l'index local est dans mcp-registry.ts)
export interface RegistryField {
  name: string;
  description?: string;
  isRequired?: boolean;
  isSecret?: boolean;
  default?: string;
  value?: string;
}
export interface RegistryServer {
  name: string;
  title?: string;
  description?: string;
  version?: string;
  websiteUrl?: string;
  repository?: { url?: string };
  remotes?: Array<{ type: string; url: string; headers?: RegistryField[] }>;
  packages?: Array<{
    registryType?: string;
    identifier?: string;
    version?: string;
    transport?: { type?: string };
    environmentVariables?: RegistryField[];
  }>;
}

export function fromRegistry(server: RegistryServer): CatalogEntry {
  const base = {
    id: server.name,
    name: server.title ?? server.name.split('/').pop() ?? server.name,
    description: server.description ?? '',
    publisher: publisherLabel(server.name),
    homepage: server.websiteUrl ?? server.repository?.url,
    kind: 'mcp' as const,
    verified: false,
  };
  const remote = server.remotes?.find((r) => r.type === 'streamable-http') ?? server.remotes?.find((r) => r.type === 'sse');
  if (remote) {
    return {
      ...base,
      install: {
        transport: 'http',
        url: remote.url,
        headers: (remote.headers ?? []).map((h) => ({
          name: h.name,
          label: h.description ?? h.name,
          secret: h.isSecret ?? true,
          required: h.isRequired ?? false,
          // Le registre décrit souvent l'en-tête Authorization sans préciser la forme : on propose « Bearer … ».
          format: h.name.toLowerCase() === 'authorization' ? 'Bearer {{value}}' : undefined,
        })),
      },
    };
  }
  const npm = server.packages?.find((p) => p.registryType === 'npm' && (p.transport?.type ?? 'stdio') === 'stdio');
  if (npm?.identifier) {
    return {
      ...base,
      install: {
        transport: 'stdio',
        command: 'npx',
        args: ['-y', npm.version ? `${npm.identifier}@${npm.version}` : npm.identifier],
        env: (npm.environmentVariables ?? []).map((v) => ({
          name: v.name,
          label: v.description ?? v.name,
          secret: v.isSecret ?? false,
          required: v.isRequired ?? false,
          default: v.default,
        })),
      },
    };
  }
  const types = [...new Set((server.packages ?? []).map((p) => p.registryType ?? '?'))].join(', ');
  return { ...base, unsupported: types ? `Paquet ${types} : non pris en charge par Hive (seuls npm et les serveurs distants le sont).` : 'Aucune méthode d’installation décrite.' };
}

/**
 * L'éditeur lisible, à partir de l'espace de noms que le registre a vérifié à la publication :
 * « com.notion/… » → notion.com (prouvé par le DNS du domaine), « io.github.x/… » → github.com/x (prouvé par GitHub).
 */
export function publisherLabel(name: string): string {
  const namespace = name.split('/')[0] ?? name;
  if (namespace.startsWith('io.github.')) return `github.com/${namespace.slice('io.github.'.length)}`;
  return namespace.split('.').reverse().join('.');
}
