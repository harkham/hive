// Petit serveur MCP pour les tests : lancé en stdio par Hive comme le serait un vrai serveur (npx …).
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const server = new McpServer({ name: 'echo', version: '1.0.0' });

server.registerTool(
  'repeter',
  { description: 'Répète le texte donné.', inputSchema: { texte: z.string() }, annotations: { readOnlyHint: true } },
  async ({ texte }) => ({ content: [{ type: 'text', text: `écho : ${texte}` }] }),
);

server.registerTool('echouer', { description: 'Échoue toujours.', inputSchema: {} }, async () => ({
  content: [{ type: 'text', text: 'raté exprès' }],
  isError: true,
}));

await server.connect(new StdioServerTransport());
