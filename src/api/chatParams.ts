import type { ChatParams } from './types.js';

type ParameterKind = 'number' | 'integer' | 'boolean' | 'text' | 'choice' | 'stop'
  | 'think' | 'reasoning_tags' | 'object' | 'format' | 'logit_bias' | 'keep_alive';

export interface ChatParameterField {
  key: string;
  label: string;
  kind: ParameterKind;
  placeholder?: string;
  choices?: readonly string[];
}

export const CHAT_PARAMETER_FIELDS: readonly ChatParameterField[] = [
  { key: 'temperature', label: 'Temperature', kind: 'number' },
  { key: 'max_tokens', label: 'Max tokens', kind: 'integer' },
  { key: 'top_p', label: 'Top P', kind: 'number' },
  { key: 'function_calling', label: 'Function calling', kind: 'choice', choices: ['default', 'native', 'legacy'] },
  { key: 'reasoning_effort', label: 'Reasoning effort', kind: 'text', placeholder: 'low / medium / high' },
  { key: 'think', label: 'Thinking (Ollama)', kind: 'think', placeholder: 'true / false / low / medium / high / max' },
  { key: 'top_k', label: 'Top K', kind: 'integer' },
  { key: 'min_p', label: 'Min P', kind: 'number' },
  { key: 'frequency_penalty', label: 'Frequency penalty', kind: 'number' },
  { key: 'presence_penalty', label: 'Presence penalty', kind: 'number' },
  { key: 'repeat_penalty', label: 'Repeat penalty', kind: 'number' },
  { key: 'repeat_last_n', label: 'Repeat last N', kind: 'integer' },
  { key: 'seed', label: 'Seed', kind: 'integer' },
  { key: 'stop', label: 'Stop sequences', kind: 'stop', placeholder: '["END", "\\n\\n"]' },
  { key: 'stream_response', label: 'Stream response', kind: 'boolean' },
  { key: 'tool_approval_mode', label: 'Tool approval', kind: 'choice', choices: ['ask', 'auto', 'full'] },
  { key: 'num_ctx', label: 'Context length', kind: 'integer' },
  { key: 'num_batch', label: 'Batch size', kind: 'integer' },
  { key: 'num_keep', label: 'Tokens to keep', kind: 'integer' },
  { key: 'num_thread', label: 'Threads', kind: 'integer' },
  { key: 'num_gpu', label: 'GPU layers', kind: 'integer' },
  { key: 'use_mmap', label: 'Memory mapping', kind: 'boolean' },
  { key: 'use_mlock', label: 'Memory locking', kind: 'boolean' },
  { key: 'keep_alive', label: 'Keep alive', kind: 'keep_alive', placeholder: '5m / 0 / -1' },
  { key: 'mirostat', label: 'Mirostat', kind: 'integer', choices: ['0', '1', '2'] },
  { key: 'mirostat_eta', label: 'Mirostat eta', kind: 'number' },
  { key: 'mirostat_tau', label: 'Mirostat tau', kind: 'number' },
  { key: 'tfs_z', label: 'Tail free sampling', kind: 'number' },
  { key: 'format', label: 'Format (Ollama)', kind: 'format', placeholder: 'json / JSON schema object' },
  { key: 'response_format', label: 'Response format', kind: 'object', placeholder: 'JSON object' },
  { key: 'logit_bias', label: 'Logit bias', kind: 'logit_bias', placeholder: 'token:bias / JSON object' },
  { key: 'reasoning_tags', label: 'Reasoning tags', kind: 'reasoning_tags', placeholder: 'true / false / ["<think>", "</think>"]' },
  { key: 'stream_delta_chunk_size', label: 'Stream chunk size', kind: 'integer' },
  { key: 'compact_token_threshold', label: 'Compaction threshold', kind: 'integer' },
  { key: 'custom_params', label: 'Custom parameters', kind: 'object', placeholder: 'JSON object' },
];

export function formatChatParameter(value: unknown): string {
  if (value === undefined || value === null) return '';
  return typeof value === 'string' ? value : JSON.stringify(value);
}

export function parseChatParamsJson(value: string): ChatParams {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error('Parameters must contain valid JSON.');
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Parameters must be a JSON object.');
  }
  return parsed as ChatParams;
}

export function parseChatParameter(field: ChatParameterField, input: string): unknown {
  const value = input.trim();
  if (!value) return undefined;
  const invalid = (expected: string): never => { throw new Error(`Expected ${expected}.`); };
  switch (field.kind) {
    case 'number':
    case 'integer': {
      const number = Number(value);
      if (!Number.isFinite(number) || (field.kind === 'integer' && !Number.isSafeInteger(number))) {
        return invalid(field.kind === 'integer' ? 'an integer' : 'a finite number');
      }
      if (field.choices && !field.choices.includes(String(number))) return invalid(field.choices.join(', '));
      return number;
    }
    case 'boolean':
      if (value === 'true' || value === 'false') return value === 'true';
      return invalid('true or false');
    case 'choice':
      if (!field.choices?.includes(value)) return invalid(field.choices!.join(', '));
      return value;
    case 'think':
      if (value === 'true' || value === 'false') return value === 'true';
      if (['low', 'medium', 'high', 'max'].includes(value)) return value;
      return invalid('true, false, low, medium, high, or max');
    case 'stop':
    case 'reasoning_tags': {
      if (field.kind === 'reasoning_tags' && (value === 'true' || value === 'false')) return value === 'true';
      let parsed: unknown;
      try { parsed = JSON.parse(value); } catch { return invalid('a JSON array of strings'); }
      if (!Array.isArray(parsed) || !parsed.every(item => typeof item === 'string')) return invalid('a JSON array of strings');
      if (field.kind === 'reasoning_tags' && parsed.length !== 2) return invalid('two reasoning tags');
      return parsed;
    }
    case 'format':
      if (value === 'json') return value;
      return parseChatParamsJson(value);
    case 'object':
      return parseChatParamsJson(value);
    case 'logit_bias':
      return value.startsWith('{') ? parseChatParamsJson(value) : value;
    case 'keep_alive':
      return Number.isFinite(Number(value)) ? Number(value) : value;
    case 'text':
      return value;
  }
}
