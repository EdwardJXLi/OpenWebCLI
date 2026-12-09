import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { getActiveBranch, getMessageText } from '../../api/chatTree.js';
import type { OpenWebUIClient } from '../../api/client.js';
import type { ChatMessageNode, ChatTitleIdResponse } from '../../api/types.js';
import { id, readOnly, toolResult } from './tools.js';

const CHAT_SEARCH_PAGE_SIZE = 60;
const CHAT_SNIPPET_BATCH_SIZE = 5;
const CHAT_VIEW_MAX_MESSAGES = 100;
const CHAT_VIEW_MAX_CHARS = 100_000;

function queryTerms(query: string): string[] {
  const phrase = query.toLowerCase().split(/\s+/)
    .filter((word) => !/^(tag|folder|pinned|archived|shared):/.test(word))
    .join(' ');
  if (!phrase) return [];
  return [phrase, ...new Set(phrase.match(/[a-z0-9]+/g) ?? [])].slice(0, 13);
}

function viewMessages(messages: ChatMessageNode[], offset: number, maxChars: number, messageOffset: number) {
  const selected: Array<{ role: string; content: string }> = [];
  let remaining = maxChars;
  let nextMessageOffset: number | undefined;
  for (
    let index = messages.length - offset - 1;
    index >= 0 && selected.length < CHAT_VIEW_MAX_MESSAGES && remaining > 0;
    index--
  ) {
    const message = messages[index]!;
    const text = getMessageText(message);
    const start = selected.length === 0 ? messageOffset : 0;
    const content = typeof text === 'string' ? text.slice(start) : '';
    if (content.length > remaining) {
      if (selected.length > 0) break;
      let end = remaining;
      if (/^[\uD800-\uDBFF][\uDC00-\uDFFF]$/.test(content.slice(end - 1, end + 1))) {
        end = remaining === 1 ? 2 : end - 1;
      }
      const excerpt = content.slice(0, end);
      selected.push({ role: message.role, content: excerpt });
      if (end < content.length) nextMessageOffset = start + end;
      break;
    }
    selected.push({ role: message.role, content });
    remaining -= content.length;
  }

  const nextOffset = nextMessageOffset === undefined ? offset + selected.length : offset;
  return {
    messages: selected.reverse(),
    ...(nextOffset < messages.length
      ? { truncated: true, total_messages: messages.length, returned_messages: selected.length }
      : {}),
    ...(nextOffset < messages.length ? { next_offset: nextOffset } : {}),
    ...(nextMessageOffset !== undefined ? { next_message_offset: nextMessageOffset } : {}),
  };
}

export function registerChatTools(server: McpServer, client: OpenWebUIClient): void {
  server.registerTool('search_chats', {
    description: 'Search the OpenWebUI account’s saved chats by title and message text.',
    inputSchema: z.object({
      query: z.string().trim().min(1).describe('Exact phrase or keywords.'),
      count: z.int().min(1).max(50).default(5).describe('Maximum number of matching chats.'),
      start_timestamp: z.int().nonnegative().optional().describe('Earliest update time in Unix seconds.'),
      end_timestamp: z.int().nonnegative().optional().describe('Latest update time in Unix seconds.'),
    }),
    annotations: readOnly,
  }, async ({ query, count, start_timestamp, end_timestamp }, { mcpReq: { signal } }) => {
    const matches: ChatTitleIdResponse[] = [];
    let remaining = count * 3;
    for (let page = 1; remaining > 0 && matches.length < count; page++) {
      const results = await client.searchChats(query, page, signal);
      for (const chat of results.slice(0, remaining)) {
        if (start_timestamp !== undefined && chat.updated_at < start_timestamp) continue;
        if (end_timestamp !== undefined && chat.updated_at > end_timestamp) continue;
        matches.push(chat);
        if (matches.length === count) break;
      }
      if (results.length < CHAT_SEARCH_PAGE_SIZE) break;
      remaining -= results.length;
    }

    const needles = queryTerms(query);
    const chats = [];
    for (let start = 0; start < matches.length; start += CHAT_SNIPPET_BATCH_SIZE) {
      const batch = matches.slice(start, start + CHAT_SNIPPET_BATCH_SIZE);
      const rows = await Promise.all(batch.map(async ({ id, title, updated_at }) => {
        const snippet = await client.getChatSearchSnippet(id, query, signal);
        const titleMatches = needles.some((needle) => title.toLowerCase().includes(needle));
        return { id, title, updated_at, snippet: snippet || (titleMatches ? `Title match: ${title}` : '') };
      }));
      chats.push(...rows);
    }
    return toolResult({ chats }, JSON.stringify(chats));
  });

  server.registerTool('view_chat', {
    description: 'Read the active conversation branch of one of the OpenWebUI account’s saved chats.',
    inputSchema: z.object({
      chat_id: id.describe('Chat ID from search_chats.'),
      offset: z.int().nonnegative().default(0).describe('Number of newest messages to skip. Use next_offset to continue.'),
      message_offset: z.int().nonnegative().default(0)
        .describe('Offset within the first message. Use next_message_offset when present.'),
      max_chars: z.int().min(1).max(CHAT_VIEW_MAX_CHARS).default(20_000)
        .describe('Maximum text length. A message longer than this limit can be clipped.'),
    }),
    annotations: readOnly,
  }, async ({ chat_id, offset, max_chars, message_offset }, { mcpReq: { signal } }) => {
    const [chat, user] = await Promise.all([client.getChat(chat_id, signal), client.getSessionUser(signal)]);
    if (!user?.id || chat?.id !== chat_id || !chat.chat || chat.user_id !== user.id) {
      throw new Error('Chat not found or access denied.');
    }
    return toolResult({
      id: chat.id,
      title: chat.title,
      updated_at: chat.updated_at,
      created_at: chat.created_at,
      ...viewMessages(getActiveBranch(chat.chat), offset, max_chars, message_offset),
    });
  });
}
