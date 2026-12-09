import type { CallToolResult } from '@modelcontextprotocol/server';
import { z } from 'zod';

export const readOnly = { readOnlyHint: true, destructiveHint: false, openWorldHint: true };
export const id = z.string().regex(/^[a-zA-Z0-9_-][a-zA-Z0-9_.:-]*$/);

export function toolResult(data: Record<string, unknown>, text = JSON.stringify(data)): CallToolResult {
  return {
    content: [{ type: 'text', text }],
    structuredContent: data,
  };
}
