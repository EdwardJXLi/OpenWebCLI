import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import type { Command } from 'commander';
import { loadMcpSettings } from '../../config/store.js';
import { createClientFromOptions, type GlobalCliOptions } from '../context.js';
import { registerChatTools } from '../mcp/chats.js';
import { registerKnowledgeTools } from '../mcp/knowledge.js';
import { registerMemoryTools } from '../mcp/memories.js';
import { registerNoteTools } from '../mcp/notes.js';

export function registerMcpCommand(program: Command): void {
  program
    .command('mcp')
    .description('Serve OpenWebUI tools over MCP stdio')
    .action(async (_opts: unknown, cmd: Command) => {
      const { client } = await createClientFromOptions(cmd.optsWithGlobals<GlobalCliOptions>());
      const settings = await loadMcpSettings();
      serveStdio(() => {
        const server = new McpServer({ name: 'owcli', version: program.version() ?? 'unknown' });
        if (settings.knowledge) registerKnowledgeTools(server, client);
        if (settings.chat) registerChatTools(server, client);
        if (settings.notes) registerNoteTools(server, client);
        if (settings.memories) registerMemoryTools(server, client);
        return server;
      });
    });
}
