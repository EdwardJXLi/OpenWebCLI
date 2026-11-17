import { it } from 'node:test';
import assert from 'node:assert/strict';
import { CHAT_PARAMETER_FIELDS, formatChatParameter, parseChatParameter, parseChatParamsJson } from '../src/api/chatParams.js';

const field = (key: string) => CHAT_PARAMETER_FIELDS.find(field => field.key === key)!;

it('parses model parameter values without losing false, zero, or structured values', () => {
  for (const [key, input, expected] of [
    ['temperature', '0', 0],
    ['seed', '0', 0],
    ['num_ctx', '32768', 32768],
    ['reasoning_effort', 'xhigh', 'xhigh'],
    ['think', 'false', false],
    ['think', 'high', 'high'],
    ['stream_response', 'false', false],
    ['stop', '["END", "\\n\\n"]', ['END', '\n\n']],
    ['reasoning_tags', '["<think>", "</think>"]', ['<think>', '</think>']],
    ['reasoning_tags', 'false', false],
    ['keep_alive', '-1', -1],
    ['keep_alive', '5m', '5m'],
    ['format', 'json', 'json'],
    ['format', '{"type":"object"}', { type: 'object' }],
    ['custom_params', '{"thinking":{"budget_tokens":8192}}', { thinking: { budget_tokens: 8192 } }],
    ['top_p', ' ', undefined],
  ] as const) {
    assert.deepEqual(parseChatParameter(field(key), input), expected, key);
  }
});

it('rejects malformed model parameter values', () => {
  for (const [key, input] of [
    ['temperature', '0.7oops'], ['temperature', 'Infinity'], ['seed', '1.5'],
    ['think', 'enabled'], ['stream_response', 'yes'], ['function_calling', 'other'],
    ['stop', '[1]'], ['stop', 'END'], ['reasoning_tags', '["<think>"]'],
    ['custom_params', '[]'], ['response_format', '{invalid'],
  ]) {
    assert.throws(() => parseChatParameter(field(key!), input!), Error, key);
  }
});

it('round trips stored parameter objects and preserves provider-specific values', () => {
  const params = { think: false, seed: 0, stop: ['END'], custom_params: { thinking: { budget_tokens: 8192 } } };
  assert.deepEqual(parseChatParamsJson(JSON.stringify(params)), params);
  for (const value of [false, 0, ['END'], { type: 'json_object' }]) {
    assert.deepEqual(JSON.parse(formatChatParameter(value)), value);
  }
  for (const input of ['null', '[]', '0', '"text"', '{invalid']) {
    assert.throws(() => parseChatParamsJson(input), /JSON/);
  }
});
