import type { CallToolResult, McpServer } from '@modelcontextprotocol/server';
import { RE2JS } from 're2js';
import { z } from 'zod';
import { ApiError, KNOWLEDGE_PAGE_SIZE, type OpenWebUIClient } from '../../api/client.js';
import type { FileItem, KnowledgeFileItem, KnowledgePage } from '../../api/types.js';
import { id, readOnly, toolResult } from './tools.js';

const pageNumber = z.int().positive().default(1).describe('Page number. Use next_page to continue.');
const MAX_FILE_CHARS = 100_000;
const MAX_GREP_MATCHES = 50;
const GREP_BATCH_SIZE = 8;

function sliceFileText(text: string, offset: number, maxChars: number, lineNumbers: boolean) {
  let totalChars = 0;
  let index = 0;
  let start = text.length;
  let end = text.length;
  let firstLine = 1;
  for (const char of text) {
    if (totalChars === offset) start = index;
    if (totalChars === offset + maxChars) end = index;
    if (lineNumbers && totalChars < offset && char === '\n') firstLine++;
    index += char.length;
    totalChars++;
  }
  const returnedChars = Math.min(maxChars, Math.max(totalChars - offset, 0));
  const nextOffset = offset + returnedChars;
  const truncated = nextOffset < totalChars;
  const slice = text.slice(start, end);
  return {
    content: lineNumbers ? slice.split('\n').map((line, i) => `${firstLine + i}: ${line}`).join('\n') : slice,
    ...(truncated || offset > 0 ? { offset, total_chars: totalChars, returned_chars: returnedChars, truncated } : {}),
    ...(truncated ? { next_offset: nextOffset } : {}),
  };
}

function readFileLines(text: string, startLine = 1, endLine = startLine + 99) {
  const lines = text.split('\n');
  const limit = Math.min(lines.length, endLine);
  const output: string[] = [];
  let remaining = MAX_FILE_CHARS;
  let lastLine = startLine - 1;
  for (let line = startLine; line <= limit; line++) {
    const numbered = `${line}: ${lines[line - 1]}`;
    let end = 0;
    let length = 0;
    for (const char of numbered) {
      if (length === remaining) break;
      length++;
      end += char.length;
    }
    if (output.length > 0 && end < numbered.length) break;
    output.push(numbered.slice(0, end));
    lastLine = line;
    remaining -= length + 1;
    if (remaining <= 0) break;
  }
  return {
    content: output.join('\n'),
    total_lines: lines.length,
    showing_lines: `${startLine}-${lastLine}`,
    ...(lastLine < lines.length && { truncated: true, next_start_line: lastLine + 1 }),
  };
}

function makeLineMatcher(pattern: string, caseInsensitive: boolean): (line: string) => boolean {
  if (!/\||\.[*+?]|\\[dws.^$?*+()\[\]{}]|\[.+\]/.test(pattern)) {
    if (!caseInsensitive) return (line) => line.includes(pattern);
    const lower = pattern.toLowerCase();
    return (line) => line.toLowerCase().includes(lower);
  }

  let regex: RE2JS;
  try {
    const normalized = pattern.replaceAll('\\|', '|').replaceAll('\\|', '|');
    regex = RE2JS.compile(normalized, caseInsensitive ? RE2JS.CASE_INSENSITIVE : 0);
  } catch (error) {
    throw new Error(`Invalid or unsupported regex (RE2 syntax): ${(error as Error).message}`);
  }
  let remainingMs = 2_000;
  return (line) => {
    const start = performance.now();
    const matched = regex.test(line);
    remainingMs -= performance.now() - start;
    if (remainingMs <= 0) throw new Error('Search exceeded 2 seconds. Narrow the pattern.');
    return matched;
  };
}

async function* grepFiles(client: OpenWebUIClient, fileId: string | undefined, signal: AbortSignal) {
  if (fileId) {
    yield await client.getFile(fileId, signal);
    return;
  }
  const seen = new Set<string>();
  let page: number | undefined = 1;
  while (page !== undefined) {
    const result = await client.searchKnowledgeFiles(page, undefined, signal);
    const files = result.items.filter(({ id }) => {
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    });
    for (let i = 0; i < files.length; i += GREP_BATCH_SIZE) {
      const batch = await Promise.all(files.slice(i, i + GREP_BATCH_SIZE).map(async ({ id }) => {
        try {
          return await client.getFile(id, signal);
        } catch (error) {
          if (error instanceof ApiError && (error.status === 403 || error.status === 404)) return null;
          throw error;
        }
      }));
      for (const file of batch) if (file) yield file;
    }
    page = result.next_page;
  }
}

async function grepKnowledge(
  files: AsyncIterable<FileItem>,
  pattern: string,
  caseInsensitive: boolean,
  countOnly: boolean,
): Promise<CallToolResult> {
  const match = makeLineMatcher(pattern, caseInsensitive);
  const output: string[] = [];
  let total = 0;
  let foundFiles = false;
  for await (const file of files) {
    foundFiles = true;
    const text = file.data?.content;
    if (!text) continue;
    const filename = file.filename ?? file.meta?.name ?? file.id;
    let count = 0;
    let start = 0;
    let lineNumber = 1;
    do {
      const newline = text.indexOf('\n', start);
      const line = text.slice(start, newline < 0 ? undefined : newline);
      if (match(line)) {
        count++;
        if (!countOnly && output.length < MAX_GREP_MATCHES) {
          output.push(`${file.id}  ${filename}:${lineNumber}: ${line}`);
        }
      }
      lineNumber++;
      start = newline + 1;
    } while (start > 0);
    if (countOnly && count > 0) output.push(`${file.id}  ${filename}: ${count}`);
    total += count;
  }
  if (!foundFiles) throw new Error('No accessible files found');
  if (total === 0) output.push(`No matches for "${pattern}"`);
  else if (countOnly) output.push(`[${total} total matches]`);
  else if (total > MAX_GREP_MATCHES) {
    output.push(`[${MAX_GREP_MATCHES} of ${total} matches shown — use file_id to narrow]`);
  }
  return { content: [{ type: 'text', text: output.join('\n') }] };
}

export function registerKnowledgeTools(server: McpServer, client: OpenWebUIClient): void {
  server.registerTool('list_knowledge_bases', {
    description: 'List knowledge bases that the OpenWebUI account can read.',
    inputSchema: z.object({ page: pageNumber }),
    annotations: readOnly,
  }, async ({ page }, { mcpReq: { signal } }) => {
    const { items, ...pagination } = await client.listKnowledgePage(page, signal);
    const knowledge_bases = items.map(({ id, name, description }) => ({ id, name, description }));
    return toolResult({ knowledge_bases, ...pagination });
  });

  server.registerTool('list_knowledge_files', {
    description: 'List files in a knowledge base or filter them by filename.',
    inputSchema: z.object({
      knowledge_id: id.describe('Knowledge base ID from list_knowledge_bases.'),
      page: pageNumber,
      query: z.string().trim().min(1).optional().describe('Optional filename search.'),
    }),
    annotations: readOnly,
  }, async ({ knowledge_id, page, query }, { mcpReq: { signal } }) => {
    const { items, ...pagination } = await client.listKnowledgeFiles(knowledge_id, page, query, signal);
    const files = items.map((file) => ({
      id: file.id,
      filename: file.filename ?? file.meta?.name,
      content_type: file.meta?.content_type,
    }));
    return toolResult({ files, ...pagination });
  });

  server.registerTool('search_knowledge_files', {
    description: 'Find files by filename across accessible knowledge bases or within a specific knowledge base.',
    inputSchema: z.object({
      query: z.string(),
      knowledge_id: id.optional(),
      count: z.int().positive().default(5),
      skip: z.int().nonnegative().default(0),
    }),
    annotations: readOnly,
  }, async ({ query, knowledge_id, count, skip }, { mcpReq: { signal } }) => {
    let page: number | undefined = Math.floor(skip / KNOWLEDGE_PAGE_SIZE) + 1;
    let offset = skip % KNOWLEDGE_PAGE_SIZE;
    const matching: KnowledgeFileItem[] = [];
    while (page !== undefined && matching.length < count) {
      const result: KnowledgePage<KnowledgeFileItem> = knowledge_id
        ? await client.listKnowledgeFiles(knowledge_id, page, query, signal)
        : await client.searchKnowledgeFiles(page, query, signal);
      matching.push(...result.items.slice(offset, offset + count - matching.length));
      offset = 0;
      page = result.next_page;
    }
    const files = matching.map((file) => ({
      id: file.id,
      filename: file.filename ?? file.meta?.name,
      knowledge_id: file.collection?.id,
      knowledge_name: file.collection?.name,
      updated_at: file.updated_at,
    }));
    return toolResult({ files }, JSON.stringify(files));
  });

  server.registerTool('query_knowledge_files', {
    description: 'Find ranked passages in indexed OpenWebUI knowledge files. Use the returned file IDs to read more.',
    inputSchema: z.object({
      query: z.string().trim().min(1).describe('Search query in natural language.'),
      knowledge_ids: z.array(id).min(1).optional().describe('Knowledge base IDs. Omit to search all accessible bases.'),
      count: z.int().min(1).max(50).default(5).describe('Maximum number of passages to return.'),
    }),
    annotations: readOnly,
  }, async ({ query, knowledge_ids, count }, { mcpReq: { signal } }) => {
    const requested = new Set(knowledge_ids);
    const collectionIds = new Set<string>();
    let page: number | undefined = 1;
    while (page !== undefined) {
      const result = await client.listKnowledgePage(page, signal);
      for (const item of result.items) {
        if (requested.size === 0 || requested.has(item.id)) collectionIds.add(item.id);
      }
      if (requested.size > 0 && collectionIds.size === requested.size) break;
      page = result.next_page;
    }
    if (collectionIds.size < requested.size) {
      throw new Error('One or more knowledge bases are unavailable to this OpenWebUI account.');
    }
    const matches = collectionIds.size > 0
      ? await client.queryKnowledgeFiles([...collectionIds], query, count, signal)
      : [];
    return toolResult({ matches });
  });

  server.registerTool('grep_knowledge_files', {
    description: 'Find exact text or RE2 pattern matches in knowledge files and report matching line numbers.',
    inputSchema: z.object({
      pattern: z.string().max(4096).refine((pattern) => !!pattern.trim(), 'Pattern is required'),
      file_id: id.optional().describe('Limit search to this file ID.'),
      case_insensitive: z.boolean().default(false),
      count_only: z.boolean().default(false),
    }),
    annotations: readOnly,
  }, async ({ pattern, file_id, case_insensitive, count_only }, { mcpReq: { signal } }) =>
    grepKnowledge(grepFiles(client, file_id, signal), pattern, case_insensitive, count_only));

  server.registerTool('view_file', {
    description: 'Read extracted file text by character offset or by inclusive, 1-based line range.',
    inputSchema: z.object({
      file_id: id.describe('File ID from a knowledge file search or listing.'),
      offset: z.int().nonnegative().default(0).describe('Zero-based character offset.'),
      max_chars: z.int().positive().default(10_000).describe('Characters to read, capped at 100000.'),
      line_numbers: z.boolean().default(false).describe('Show line numbers in character mode.'),
      start_line: z.int().positive().optional().describe('First line to read. Enables line mode.'),
      end_line: z.int().positive().optional().describe('Last line to read. Enables line mode.'),
    }),
    annotations: readOnly,
  }, async ({ file_id, offset, max_chars, line_numbers, start_line, end_line }, { mcpReq: { signal } }) => {
    const file = await client.getFile(file_id, signal);
    const text = file.data?.content ?? '';
    return toolResult({
      id: file.id,
      filename: file.filename ?? file.meta?.name,
      updated_at: file.updated_at,
      created_at: file.created_at,
      ...(start_line !== undefined || end_line !== undefined
        ? readFileLines(text, start_line, end_line)
        : sliceFileText(text, offset, Math.min(max_chars, MAX_FILE_CHARS), line_numbers)),
    });
  });
}
