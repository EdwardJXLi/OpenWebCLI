import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { OpenWebUIClient } from '../../api/client.js';
import type { MemoryItem } from '../../api/types.js';
import { id, readOnly, toolResult } from './tools.js';

function memoryFields({ id, type, path, content, created_at, updated_at }: MemoryItem) {
  return { id, type, path, content, created_at, updated_at };
}

export function registerMemoryTools(server: McpServer, client: OpenWebUIClient): void {
  server.registerTool('search_memories', {
    description: 'Find memories saved by this OpenWebUI account by content, path, type, or exact ID.',
    inputSchema: z.object({
      query: z.string().trim().optional().describe('Text to find in memory content or paths.'),
      count: z.int().min(1).max(100).default(5).describe('Maximum number of memories to return.'),
      type: z.enum(['user', 'context', 'all']).default('all'),
      path: z.string().trim().min(1).optional().describe('Memory path to search around.'),
      memory_id: id.optional().describe('Exact memory ID to read.'),
    }),
    annotations: readOnly,
  }, async ({ query, count, type, path, memory_id }, { mcpReq: { signal } }) => {
    const results = await client.searchMemories({ query: query || undefined, limit: count, type, path, memory_id }, signal);
    const memories = results.slice(0, count).map(memoryFields);
    return toolResult({ memories }, JSON.stringify(memories));
  });

  server.registerTool('list_memories', {
    description: 'Read a page of memories saved by this OpenWebUI account.',
    inputSchema: z.object({
      count: z.int().min(1).max(100).default(50).describe('Maximum number of memories per page.'),
      offset: z.int().nonnegative().default(0).describe('Number of memories to skip. Use next_offset to continue.'),
    }),
    annotations: readOnly,
  }, async ({ count, offset }, { mcpReq: { signal } }) => {
    const results = await client.listMemories(signal);
    if (!Array.isArray(results)) throw new Error('OpenWebUI returned an invalid memory list.');
    const memories = results.slice(offset, offset + count).map(memoryFields);
    const nextOffset = offset + memories.length;
    return toolResult({
      memories,
      total: results.length,
      ...(nextOffset < results.length ? { next_offset: nextOffset } : {}),
    });
  });
}
