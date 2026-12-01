// Les sources d'outils (paquets intégrés + serveurs MCP) et les outils effectifs d'un agent :
// ceux déclarés dans son agent.ts, plus ceux activés pour lui dans l'interface (table agent_tools).
import { z } from 'zod';
import { getPack, packs } from '../tools/packs.ts';
import { db } from './db.ts';
import { callMcpTool, getMcpServer, listMcpServers, type McpServer, type McpTool } from './mcp.ts';
import { declaredTools, type ReadyAgent } from './registry.ts';
import { toToolDefinition } from './tools.ts';
import type { AnyTool, ToolAccess } from './types.ts';

export interface SourceTool {
  key: string;
  /** Nom vu par Claude. */
  name: string;
  description: string;
  inputSchema: unknown;
  /** Niveau proposé quand on l'active. */
  defaultAccess: ToolAccess;
  readOnlyHint?: boolean;
}

export interface ToolSource {
  id: string;
  kind: 'integre' | 'mcp';
  name: string;
  description: string;
  ready: boolean;
  message?: string;
  error?: string | null;
  details?: { transport: string; target: string; source: string; toolsAt: string | null };
  tools: SourceTool[];
}

/** Nom d'outil accepté par l'API (lettres, chiffres, _ et -, 64 caractères au plus). */
function mcpToolName(serverId: string, tool: string): string {
  return `${serverId.replaceAll('-', '_')}__${tool}`.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64);
}

function mcpSourceTools(server: McpServer): SourceTool[] {
  return server.tools.map((tool) => ({
    key: `mcp:${server.id}:${tool.name}`,
    name: mcpToolName(server.id, tool.name),
    description: tool.description ?? tool.title ?? '',
    inputSchema: tool.inputSchema,
    // Un outil MCP démarre toujours « avec ton accord » : ses annotations (lecture seule…) sont déclarées par le serveur lui-même.
    defaultAccess: 'validation',
    readOnlyHint: tool.annotations?.readOnlyHint,
  }));
}

export function listSources(): ToolSource[] {
  const integrated: ToolSource[] = packs.map((pack) => {
    const status = pack.status();
    return {
      id: pack.id,
      kind: 'integre',
      name: pack.name,
      description: pack.description,
      ready: status.ready,
      message: status.message,
      tools: pack.tools.map((tool) => {
        const def = toToolDefinition(tool);
        return {
          key: `pack:${pack.id}:${tool.name}`,
          name: tool.name,
          description: tool.description,
          // Un outil serveur (web) n'a pas de schéma : c'est l'API qui le définit.
          inputSchema: 'input_schema' in def ? def.input_schema : null,
          defaultAccess: tool.access,
        };
      }),
    };
  });
  const mcp: ToolSource[] = listMcpServers().map((server) => ({
    id: server.id,
    kind: 'mcp',
    name: server.name,
    description: server.description,
    ready: !server.last_error && server.tools.length > 0,
    error: server.last_error,
    details: {
      transport: server.transport,
      target: server.transport === 'http' ? server.url! : [server.command, ...server.args].join(' '),
      source: server.source,
      toolsAt: server.tools_at,
    },
    tools: mcpSourceTools(server),
  }));
  return [...integrated, ...mcp];
}

// ---- Activation par agent
export function getAgentToolSettings(agentId: string): Array<{ tool_key: string; access: ToolAccess }> {
  return db().prepare('SELECT tool_key, access FROM agent_tools WHERE agent_id = ? ORDER BY tool_key').all(agentId) as Array<{
    tool_key: string;
    access: ToolAccess;
  }>;
}

export function setAgentToolSettings(agentId: string, tools: Array<{ key: string; access: ToolAccess }>): void {
  const d = db();
  d.exec('BEGIN');
  try {
    d.prepare('DELETE FROM agent_tools WHERE agent_id = ?').run(agentId);
    const insert = d.prepare('INSERT INTO agent_tools (agent_id, tool_key, access) VALUES (?, ?, ?)');
    for (const tool of tools) insert.run(agentId, tool.key, tool.access);
    d.exec('COMMIT');
  } catch (error) {
    d.exec('ROLLBACK');
    throw error;
  }
}

/** Construit l'outil exécutable correspondant à une clé activée, avec le niveau d'accès choisi. */
function buildTool(key: string, access: ToolAccess): AnyTool | undefined {
  const [kind, sourceId, toolName] = key.split(':');
  if (!sourceId || !toolName) return undefined;
  if (kind === 'pack') {
    const tool = getPack(sourceId)?.tools.find((t) => t.name === toolName);
    return tool && { ...tool, access };
  }
  if (kind === 'mcp') {
    const server = getMcpServer(sourceId);
    const tool: McpTool | undefined = server?.tools.find((t) => t.name === toolName);
    if (!server || !tool) return undefined;
    return {
      name: mcpToolName(server.id, tool.name),
      description: `${tool.description ?? tool.title ?? ''}\n\n(Outil du serveur MCP « ${server.name} ».)`.trim(),
      input: z.record(z.string(), z.unknown()),
      jsonSchema: tool.inputSchema,
      access,
      run: (input: Record<string, unknown>) => callMcpTool(server.id, tool.name, input),
    };
  }
  return undefined;
}

/** Tous les outils d'un agent pour une exécution : ceux du code d'abord, puis ceux activés dans l'interface. */
export function resolveAgentTools(agent: ReadyAgent): AnyTool[] {
  const tools = [...declaredTools(agent.def)];
  const names = new Set(tools.map((t) => t.name));
  for (const setting of getAgentToolSettings(agent.id)) {
    const tool = buildTool(setting.tool_key, setting.access);
    if (!tool || names.has(tool.name)) continue; // déjà déclaré dans le harnais, ou source supprimée
    names.add(tool.name);
    tools.push(tool);
  }
  return tools;
}
