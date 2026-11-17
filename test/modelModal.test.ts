import { it } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { stripVTControlCharacters } from 'node:util';
import { CHAT_PARAMETER_FIELDS } from '../src/api/chatParams.js';
import type { ChatParams } from '../src/api/types.js';
import { ModelModal, type ModelModalProps } from '../src/tui/components/modals/ModelModal.js';
import { mouseEmitter } from '../src/tui/utils/mouse.js';
import { renderTerminal } from './terminal.js';

function modalProps(overrides: Partial<ModelModalProps> = {}): ModelModalProps {
  return {
    models: [], systemPrompt: 'System', params: {}, initialTab: 'params', width: 60, height: 18,
    onSelectModel: () => {}, onSaveSettings: () => {}, onClose: () => {}, ...overrides,
  };
}

function frame(output: string): string[] {
  const clean = stripVTControlCharacters(output);
  return clean.slice(clean.lastIndexOf('┌')).split('\n');
}

it('edits reasoning, sampling, and structured parameters while preserving other settings', async () => {
  let saved: ChatParams | undefined;
  const params: ChatParams = { temperature: 0.7, seed: 42, think: true, provider_option: { enabled: true } };
  const props = modalProps({ params, onSaveSettings: (_system, params) => { saved = params; } });
  const terminal = await renderTerminal(React.createElement(ModelModal, props), 60, 18);
  let current = 0;
  try {
    for (const [key, value] of [
      ['temperature', ''], ['seed', '0'], ['reasoning_effort', 'xhigh'], ['think', 'false'],
      ['stop', '["END", "\\n"]'], ['num_ctx', '32768'], ['stream_response', 'false'],
      ['custom_params', '{"thinking":{"budget_tokens":8192}}'],
    ]) {
      const target = CHAT_PARAMETER_FIELDS.findIndex(field => field.key === key);
      while (current !== target) {
        await terminal.input(current < target ? '\x1b[B' : '\x1b[A');
        current += current < target ? 1 : -1;
      }
      await terminal.input('\x15');
      if (value) await terminal.input(value);
    }
    await terminal.input('\x13');
    assert.deepEqual(saved, {
      seed: 0, think: false, provider_option: { enabled: true }, reasoning_effort: 'xhigh',
      stop: ['END', '\n'], num_ctx: 32768, stream_response: false,
      custom_params: { thinking: { budget_tokens: 8192 } },
    });
  } finally { terminal.close(); }
});

it('keeps invalid values editable and focuses the error before saving', async () => {
  const saved: ChatParams[] = [];
  let closed = false;
  const props = modalProps({
    onSaveSettings: (_system, params) => { saved.push(params); },
    onClose: () => { closed = true; },
  });
  const terminal = await renderTerminal(React.createElement(ModelModal, props), 60, 18);
  try {
    await terminal.input('\x1b[B');
    await terminal.input('12oops');
    await terminal.input('\r');
    assert.deepEqual(saved, []);
    assert.equal(closed, false);
    assert.ok(terminal.output().includes('Expected an integer'));
    await terminal.input('\x15');
    await terminal.input('2048');
    await terminal.input('\r');
    assert.deepEqual(saved, [{ max_tokens: 2048 }]);
    assert.equal(closed, true);
  } finally { terminal.close(); }
});

it('keeps parameter navigation usable with paging, mouse input, and resizing', async () => {
  let saved: ChatParams | undefined;
  let props = modalProps({ onSaveSettings: (_system, params) => { saved = params; } });
  const terminal = await renderTerminal(React.createElement(ModelModal, props), 60, 24);
  try {
    const row = frame(terminal.output()).findIndex(line => line.includes('Reasoning effort:'));
    assert.ok(row >= 0);
    mouseEmitter.emit('mouse', { action: 'press', button: 0, x: 4, y: row + 1 });
    await terminal.flush();
    await terminal.input('high');
    mouseEmitter.emit('mouse', { action: 'wheel_down', button: 0, x: 4, y: row + 1 });
    await terminal.flush();
    await terminal.input('low');
    for (let index = 0; index < 6; index += 1) await terminal.input('\x1b[6~');
    terminal.clearOutput();
    props = { ...props, width: 44, height: 18 };
    await terminal.rerender(React.createElement(ModelModal, props));
    const rows = frame(terminal.output());
    assert.ok(rows.some(row => row.includes('Custom parameters:')));
    assert.ok(rows.some(row => row.includes('Enter/Ctrl+S: save')));
    assert.ok(rows.length <= props.height + 1);
    await terminal.input('\x13');
    assert.deepEqual(saved, { reasoning_effort: 'high', think: 'low' });
  } finally { terminal.close(); }
});
