import './polyfill.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { tools } from './generated/registry.js';

export function buildServer(): McpServer {
  const server = new McpServer({ name: 'omni-tools', version: '0.1.0' });
  for (const t of tools) {
    server.registerTool(
      t.name,
      { title: t.title, description: t.description, inputSchema: t.schema },
      async (args: Record<string, unknown>) => {
        try {
          const result = await t.invoke(args ?? {});
          const text = typeof result === 'string' ? result : JSON.stringify(result, null, 2);
          return { content: [{ type: 'text', text }] };
        } catch (err) {
          return {
            content: [{ type: 'text', text: `Error: ${err instanceof Error ? err.message : String(err)}` }],
            isError: true
          };
        }
      }
    );
  }
  return server;
}

export const toolCount = tools.length;
