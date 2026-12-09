import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { OpenWebUIClient } from '../../api/client.js';
import type { NoteItem } from '../../api/types.js';
import { id, readOnly, toolResult } from './tools.js';

const NOTE_SEARCH_PAGE_SIZE = 60;
const NANOSECONDS_PER_SECOND = 1_000_000_000;

function noteSnippet(markdown: string, terms: string[]): string {
  const lowercase = markdown.toLowerCase();
  for (const term of terms) {
    const match = lowercase.indexOf(term);
    if (match === -1) continue;
    const start = Math.max(0, match - 50);
    const end = match + term.length + 100;
    return `${start ? '...' : ''}${markdown.slice(start, end)}${end < markdown.length ? '...' : ''}`;
  }
  return markdown.length > 150 ? `${markdown.slice(0, 150)}...` : markdown;
}

function notePages(note: NoteItem) {
  return note.data?.pages?.length ? note.data.pages : [{
    id: 'main',
    title: note.title,
    parent_id: null,
    content: note.data?.content,
  }];
}

function readMarkdown(markdown: string, offset: number, maxChars: number) {
  let start = 0;
  let end = 0;
  let position = 0;
  for (const character of markdown) {
    if (position === offset + maxChars) {
      return { content: markdown.slice(start, end), truncated: true, next_offset: position };
    }
    if (position < offset) start += character.length;
    end += character.length;
    position++;
  }
  return { content: markdown.slice(start, end) };
}

export function registerNoteTools(server: McpServer, client: OpenWebUIClient): void {
  server.registerTool('search_notes', {
    description: 'Search accessible OpenWebUI notes by title and text.',
    inputSchema: z.object({
      query: z.string().trim().describe('Search text. Use an empty string to browse recent notes.'),
      count: z.int().min(1).max(50).default(5).describe('Maximum number of matching notes.'),
      start_timestamp: z.int().nonnegative().optional().describe('Earliest update time in Unix seconds.'),
      end_timestamp: z.int().nonnegative().optional().describe('Latest update time in Unix seconds.'),
    }),
    annotations: readOnly,
  }, async ({ query, count, start_timestamp, end_timestamp }, { mcpReq: { signal } }) => {
    const notes = [];
    const terms = query ? query.toLowerCase().split(/\s+/) : [];
    const start = (start_timestamp ?? 0) * NANOSECONDS_PER_SECOND;
    const end = (end_timestamp ?? Infinity) * NANOSECONDS_PER_SECOND;
    let remaining = count * 3;
    for (let page = 1; remaining > 0 && notes.length < count; page++) {
      const result = await client.searchNotes(query, page, signal);
      if (!Array.isArray(result?.items)) throw new Error('OpenWebUI returned an invalid notes search response.');
      for (const note of result.items.slice(0, remaining)) {
        if (note.updated_at < start || note.updated_at > end) continue;
        const pageId = note.data?.page_id ?? 'main';
        notes.push({
          id: note.id,
          title: note.title,
          snippet: noteSnippet(note.data?.content?.md ?? '', terms),
          page_id: pageId,
          page_title: note.data?.page_title ?? note.title,
          url: `/notes/${encodeURIComponent(note.id)}?page=${encodeURIComponent(pageId)}`,
          updated_at: note.updated_at,
        });
        if (notes.length === count) break;
      }
      if (page * NOTE_SEARCH_PAGE_SIZE >= result.total || result.items.length < NOTE_SEARCH_PAGE_SIZE) break;
      remaining -= result.items.length;
    }
    return toolResult({ notes }, JSON.stringify(notes));
  });

  server.registerTool('view_note', {
    description: 'Read Markdown from an accessible OpenWebUI note or one of its pages.',
    inputSchema: z.object({
      note_id: id.describe('Note ID from search_notes.'),
      page_id: id.optional().describe('Page ID. Omit to read the whole note.'),
      offset: z.int().nonnegative().default(0).describe('Characters to skip. Use next_offset to continue.'),
      max_chars: z.int().min(1).max(100_000).default(20_000).describe('Maximum number of characters to return.'),
    }),
    annotations: readOnly,
  }, async ({ note_id, page_id, offset, max_chars }, { mcpReq: { signal } }) => {
    const note = await client.getNote(note_id, signal);
    if (note?.id !== note_id) throw new Error('Note not found or access denied.');
    const pages = notePages(note);
    const page = page_id ? pages.find(({ id }) => id === page_id) : pages.length === 1 ? pages[0] : undefined;
    if (page_id && !page) throw new Error('Note page not found.');

    return toolResult({
      id: note.id,
      title: note.title,
      ...readMarkdown((page ? page.content?.md : note.data?.content?.md) ?? '', offset, max_chars),
      page_id: page?.id ?? null,
      page_title: page?.title ?? null,
      pages: pages.map(({ id, title, parent_id }) => ({ id, title, parent_id: parent_id ?? null })),
      updated_at: note.updated_at,
      created_at: note.created_at,
    });
  });
}
