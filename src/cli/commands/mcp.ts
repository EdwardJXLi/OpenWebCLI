import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import type { Command } from 'commander';
import { createClientFromOptions, type GlobalCliOptions } from '../context.js';
import { registerKnowledgeTools } from '../mcp/knowledge.js';

export function registerMcpCommand(program: Command): void {
  program
    .command('mcp')
    .description('Serve OpenWebUI knowledge tools over MCP stdio')
    .action(async (_opts: unknown, cmd: Command) => {
      const { client } = await createClientFromOptions(cmd.optsWithGlobals<GlobalCliOptions>());
      serveStdio(() => {
        const server = new McpServer({ name: 'owcli', version: program.version() ?? 'unknown' });
        registerKnowledgeTools(server, client);
        return server;
      });
    });
}
