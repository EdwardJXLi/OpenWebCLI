import { it } from 'node:test';
import assert from 'node:assert/strict';
import React, { useState } from 'react';
import { stripVTControlCharacters } from 'node:util';
import { Composer, getComposerLayout } from '../src/tui/components/Composer.js';
import { mouseEmitter } from '../src/tui/utils/mouse.js';
import { renderTerminal } from './terminal.js';

it('wraps the composer to its available width and caps the editable rows', () => {
  const props = { value: 'wrapped text '.repeat(20), attachments: [], width: 100, onToggleReasoningEffort: () => {} };
  const wide = getComposerLayout(props);
  const narrow = getComposerLayout({ ...props, width: 44 });
  assert.ok(wide.inputRows > 1);
  assert.ok(narrow.inputRows > wide.inputRows);
  assert.equal(narrow.inputRows, 6);
  assert.equal(getComposerLayout({ ...props, maxInputRows: 2 }).inputRows, 2);
});

it('keeps long drafts scrollable and the reasoning control clickable after resizing', async () => {
  const initial = Array.from({ length: 10 }, (_, index) => `row-${index + 1}`).join('\n');
  const submitted: string[] = [];
  let toggles = 0;
  function Input({ width }: { width: number }) {
    const [value, setValue] = useState(initial);
    return React.createElement(Composer, {
      value, onChange: setValue, onSubmit: value => { submitted.push(value); },
      focused: true, isStreaming: false, attachments: [], width, maxInputRows: 3,
      onToggleReasoningEffort: () => { toggles += 1; },
    });
  }
  const terminal = await renderTerminal(React.createElement(Input, { width: 44 }), 60, 20);
  const frame = () => {
    const output = stripVTControlCharacters(terminal.output());
    return output.slice(output.lastIndexOf('┌')).trimEnd().split('\n');
  };
  try {
    assert.ok(frame().some(line => line.includes('row-10')));
    assert.equal(frame().length, 5);
    terminal.clearOutput();
    mouseEmitter.emit('mouse', { action: 'wheel_up', button: 0, x: 5, y: 2 });
    await terminal.flush();
    assert.ok(frame().some(line => line.includes('row-6')));
    await terminal.rerender(React.createElement(Input, { width: 60 }));
    const rows = frame();
    const row = rows.findIndex(line => line.includes('[Reasoning:'));
    assert.ok(row >= 0);
    mouseEmitter.emit('mouse', { action: 'press', button: 0, x: rows[row]!.indexOf('[Reasoning:') + 2, y: row + 1 });
    await terminal.flush();
    assert.equal(toggles, 1);
    await terminal.input('\x1b[A');
    await terminal.input('X');
    await terminal.input('\r');
    assert.deepEqual(submitted, [initial.replace('row-9\n', 'row-9X\n')]);
  } finally { terminal.close(); }
});
