// Client MCP : Hive se connecte aux serveurs installés, récupère leurs outils et les appelle pour les agents.
// Les appels passent par ctx.runTools comme les autres outils : journal, simulation et validation s'appliquent.
// Transports : http (Streamable HTTP, repli SSE) et stdio (un programme lancé sur le serveur, ex. npx).
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { getDefaultEnvironment, StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { db, now, parseJson } from './db.ts';
import { backgroundProvider } from './mcp-oauth.ts';
import { deleteSecretsWithPrefix, resolveTemplate } from './vault.ts';

export interface McpTool {
  name: string;
  title?: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; title?: string };
}

export interface McpServer {
  id: string;
  name: string;
  description: string;
  source: string;
  transport: 'http' | 'stdio';
  url: string | null;
  command: string | null;
  args: string[];
  headers: Record<string, string>;
  env: Record<string, string>;
  tools: McpTool[];
  tools_at: string | null;
  last_error: string | null;
  created_at: string;
}

type Row = Omit<McpServer, 'args' | 'headers' | 'env' | 'tools'> & { args: string; headers: string; env: string; tools: string };
const fromRow = (row: Row): McpServer => ({
  ...row,
  args: parseJson<string[]>(row.args) ?? [],
  headers: parseJson<Record<string, string>>(row.headers) ?? {},
  env: parseJson<Record<string, string>>(row.env) ?? {},
  tools: parseJson<McpTool[]>(row.tools) ?? [],
});

export const ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,30}$/;

export function listMcpServers(): McpServer[] {
  return (db().prepare('SELECT * FROM mcp_servers ORDER BY name').all() as Row[]).map(fromRow);
}

export function getMcpServer(id: string): McpServer | undefined {
  const row = db().prepare('SELECT * FROM mcp_servers WHERE id = ?').get(id) as Row | undefined;
  return row && fromRow(row);
}

export interface McpServerInput {
  id: string;
  name: string;
  description?: string;
  source?: string;
  transport: 'http' | 'stdio';
  url?: string;
  command?: string;
  args?: string[];
  headers?: Record<string, string>;
  env?: Record<string, string>;
}

/** Enregistre (ou remplace) un serveur, puis s'y connecte pour lister ses outils. */
export async function saveMcpServer(input: McpServerInput): Promise<McpServer> {
  if (!ID_PATTERN.test(input.id)) throw new Error('Identifiant invalide : minuscules, chiffres et tirets, 31 caractères au plus.');
  if (input.transport === 'http' && !input.url) throw new Error('Adresse du serveur manquante.');
  if (input.transport === 'stdio' && !input.command) throw new Error('Commande manquante.');
  const at = now();
  db()
    .prepare(
      `INSERT INTO mcp_servers (id, name, description, source, transport, url, command, args, headers, env, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET name = excluded.name, description = excluded.description, source = excluded.source,
         transport = excluded.transport, url = excluded.url, command = excluded.command, args = excluded.args,
         headers = excluded.headers, env = excluded.env, updated_at = excluded.updated_at`,
    )
    .run(
      input.id,
      input.name,
      input.description ?? '',
      input.source ?? 'manuel',
      input.transport,
      input.url ?? null,
      input.command ?? null,
      JSON.stringify(input.args ?? []),
      JSON.stringify(input.headers ?? {}),
      JSON.stringify(input.env ?? {}),
      at,
      at,
    );
  await closeClient(input.id);
  await refreshTools(input.id).catch(() => undefined); // l'erreur est gardée dans last_error et affichée
  return getMcpServer(input.id)!;
}

export async function deleteMcpServer(id: string): Promise<void> {
  await closeClient(id);
  db().prepare('DELETE FROM mcp_servers WHERE id = ?').run(id);
  db().prepare("DELETE FROM agent_tools WHERE substr(tool_key, 1, length(?)) = ?").run(`mcp:${id}:`, `mcp:${id}:`);
  deleteSecretsWithPrefix(`mcp.${id}.`);
}

// ---- Connexions (gardées ouvertes entre deux exécutions ; un serveur stdio reste lancé)
const clients = new Map<string, Promise<Client>>();

async function connect(server: McpServer): Promise<Client> {
  const headers = Object.fromEntries(Object.entries(server.headers).map(([k, v]) => [k, resolveTemplate(v)]));
  if (server.transport === 'stdio') {
    const env = Object.fromEntries(Object.entries(server.env).map(([k, v]) => [k, resolveTemplate(v)]));
    const client = new Client({ name: 'hive', version: '0.1.0' });
    const transport = new StdioClientTransport({
      command: server.command!,
      args: server.args.map(resolveTemplate),
      env: { ...getDefaultEnvironment(), ...env },
      stderr: 'pipe',
    });
    let stderr = '';
    transport.stderr?.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-2000);
    });
    try {
      await client.connect(transport);
    } catch (error) {
      throw new Error(`${error instanceof Error ? error.message : error}${stderr ? `\n${stderr.trim()}` : ''}`);
    }
    return client;
  }
  const url = new URL(server.url!);
  // Connexion OAuth (src/core/mcp-oauth.ts) si une application est enregistrée pour ce serveur : le SDK envoie le
  // jeton et le renouvelle seul. Sinon, seulement les en-têtes configurés.
  const authProvider = backgroundProvider(server.id);
  try {
    const client = new Client({ name: 'hive', version: '0.1.0' });
    await client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers }, authProvider }));
    return client;
  } catch (streamableError) {
    // Anciens serveurs : transport SSE.
    try {
      const client = new Client({ name: 'hive', version: '0.1.0' });
      await client.connect(new SSEClientTransport(url, { requestInit: { headers }, authProvider }));
      return client;
    } catch {
      throw streamableError;
    }
  }
}

function getClient(id: string): Promise<Client> {
  let pending = clients.get(id);
  if (!pending) {
    const server = getMcpServer(id);
    if (!server) return Promise.reject(new Error(`Serveur MCP inconnu : ${id}`));
    pending = connect(server);
    pending.catch(() => clients.delete(id));
    clients.set(id, pending);
  }
  return pending;
}

export async function closeClient(id: string): Promise<void> {
  const pending = clients.get(id);
  clients.delete(id);
  if (pending) await pending.then((client) => client.close()).catch(() => undefined);
}

export async function closeAllClients(): Promise<void> {
  await Promise.all([...clients.keys()].map(closeClient));
}

/** Se connecte et met à jour la liste des outils du serveur (gardée en base pour l'interface). */
export async function refreshTools(id: string): Promise<McpTool[]> {
  try {
    await closeClient(id);
    const client = await getClient(id);
    const tools: McpTool[] = [];
    let cursor: string | undefined;
    do {
      const page = await client.listTools(cursor ? { cursor } : undefined, { timeout: 30_000 });
      for (const tool of page.tools) {
        tools.push({
          name: tool.name,
          title: tool.title,
          description: tool.description,
          inputSchema: tool.inputSchema as Record<string, unknown>,
          annotations: tool.annotations,
        });
      }
      cursor = page.nextCursor;
    } while (cursor);
    db().prepare('UPDATE mcp_servers SET tools = ?, tools_at = ?, last_error = NULL WHERE id = ?').run(JSON.stringify(tools), now(), id);
    return tools;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    db().prepare('UPDATE mcp_servers SET last_error = ? WHERE id = ?').run(message, id);
    throw new Error(message);
  }
}

/** Appelle un outil et ramène son résultat à du texte pour Claude. Une erreur signalée par le serveur est levée. */
export async function callMcpTool(id: string, name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<string> {
  let client = await getClient(id);
  const call = () => client.callTool({ name, arguments: args }, undefined, { signal, timeout: 120_000 });
  let result;
  try {
    result = await call();
  } catch (error) {
    if (signal?.aborted) throw error;
    // Connexion perdue (serveur redémarré…) : on se reconnecte une fois.
    await closeClient(id);
    client = await getClient(id);
    result = await call();
  }
  const text = contentToText(result);
  if (result.isError) throw new Error(text || 'Le serveur MCP a signalé une erreur.');
  return text;
}

function contentToText(result: Record<string, unknown>): string {
  const content = Array.isArray(result.content) ? (result.content as Array<Record<string, any>>) : [];
  const parts = content.map((item) => {
    switch (item.type) {
      case 'text':
        return String(item.text);
      case 'image':
        return `[image ${item.mimeType ?? ''} non transmise]`;
      case 'audio':
        return `[audio ${item.mimeType ?? ''} non transmis]`;
      case 'resource':
        return item.resource?.text ?? `[ressource ${item.resource?.uri ?? ''}]`;
      case 'resource_link':
        return `[lien ${item.uri ?? ''}${item.name ? ` : ${item.name}` : ''}]`;
      default:
        return JSON.stringify(item);
    }
  });
  if (parts.length === 0 && result.structuredContent !== undefined) return JSON.stringify(result.structuredContent, null, 2);
  if (parts.length === 0 && 'toolResult' in result) return JSON.stringify(result.toolResult, null, 2);
  return parts.join('\n');
}
