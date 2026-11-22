import { it } from 'node:test';
import assert from 'node:assert/strict';
import React, { useState } from 'react';
import { stripVTControlCharacters } from 'node:util';
import { useInput } from 'ink';
import fs from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { MultilineTextInput, type MultilineTextInputProps } from '../src/tui/components/MultilineTextInput.js';
import { clipboardEmitter, copyActiveTextSelection } from '../src/tui/utils/clipboard.js';
import { mouseEmitter } from '../src/tui/utils/mouse.js';
import { renderTerminal } from './terminal.js';
import { withClipboardHelpers, writeClipboardHelper } from './clipboard.js';

async function renderInput(initial = '', props: Partial<MultilineTextInputProps> = {}) {
  let value = initial;
  const submitted: string[] = [];
  function Input({ focus = true }: { focus?: boolean }) {
    // The app keeps global shortcuts active when the editor loses focus.
    useInput(() => {});
    const [draft, setDraft] = useState(initial);
    value = draft;
    return React.createElement(MultilineTextInput, {
      value: draft, onChange: setDraft, onSubmit: value => { submitted.push(value); },
      width: 30, height: 3, mode: 'chat', ...props, focus,
    });
  }
  const terminal = await renderTerminal(React.createElement(Input));
  return { terminal, value: () => value, submitted, Input };
}

for (const [name, key] of [
  ['Shift+Enter', '\x1b[13;2u'], ['Alt+Enter', '\x1b\r'],
  ['Ctrl+J linefeed', '\n'], ['Ctrl+J extended key', '\x1b[106;5u'],
]) {
  it(`inserts a chat newline with ${name} and sends only on Enter`, async () => {
    const { terminal, value, submitted } = await renderInput('first');
    try {
      await terminal.input(key!);
      await terminal.input('second');
      assert.equal(value(), 'first\nsecond');
      assert.deepEqual(submitted, []);
      await terminal.input('\r');
      assert.deepEqual(submitted, ['first\nsecond']);
    } finally { terminal.close(); }
  });
}

it('preserves editor Enter, Ctrl+S, and modified Enter behavior', async () => {
  const { terminal, value, submitted } = await renderInput('first', { mode: 'editor' });
  try {
    await terminal.input('\r');
    await terminal.input('second');
    assert.equal(value(), 'first\nsecond');
    for (const key of ['\x13', '\x1b\r', '\x1b[13;5u']) await terminal.input(key);
    assert.deepEqual(submitted, ['first\nsecond', 'first\nsecond', 'first\nsecond']);
  } finally { terminal.close(); }
});

it('keeps chat shortcuts from editing the draft or sending it', async () => {
  const { terminal, value, submitted } = await renderInput('first\nsecond');
  try {
    await terminal.input('\x1b[H');
    await terminal.input('\x0b');
    await terminal.input('\x13');
    assert.equal(value(), 'first\nsecond');
    assert.deepEqual(submitted, []);
    await terminal.input('\x15');
    assert.equal(value(), '');
  } finally { terminal.close(); }
});

it('inserts bracketed multiline and command pastes at the cursor without submitting', async () => {
  const { terminal, value, submitted } = await renderInput('beforeafter');
  try {
    for (let index = 0; index < 5; index += 1) await terminal.input('\x1b[D');
    await terminal.input('\x1b[200~first\r\nsecond\rthird\x1b[201~');
    assert.equal(value(), 'beforefirst\nsecond\nthirdafter');
    await terminal.input('\x1b[200~\r\x1b[201~');
    await terminal.input('\x1b[200~/quit\x1b[201~');
    assert.equal(value(), 'beforefirst\nsecond\nthird\n/quitafter');
    assert.deepEqual(submitted, []);
  } finally { terminal.close(); }
});

it('replaces keyboard selections and deletes whole Unicode characters', async () => {
  for (const [keys, expected] of [
    [['\x1b[D', '\x1b[1;2D', 'x'], 'AxB'],
    [['\x1b[D', '\x1b[1;2D', '\x7f'], 'AB'],
    [['\x1b[D', '\x1b[1;2D', '\x1b[3~'], 'AB'],
    [['\x1b[D', '\x1b[1;2D', '\x1b[200~日本\x1b[201~'], 'A日本B'],
    [['\x1b[D', '\x7f'], 'AB'],
  ] as const) {
    const { terminal, value } = await renderInput('A😀B');
    try {
      for (const key of keys) await terminal.input(key);
      assert.equal(value(), expected);
      assert.equal(value().isWellFormed(), true);
    } finally { terminal.close(); }
  }
});

it('clears selection on blur and ignores keyboard navigation while unfocused', async () => {
  const { terminal, value, Input } = await renderInput('abc');
  try {
    await terminal.input('\x1b[1;2D');
    await terminal.rerender(React.createElement(Input, { focus: false }));
    await terminal.input('\x1b[D');
    await terminal.rerender(React.createElement(Input));
    await terminal.input('x');
    assert.equal(value(), 'abxc');
  } finally { terminal.close(); }
});

it('scrolls the chat editor with the mouse wheel and follows subsequent cursor movement', async () => {
  const { terminal } = await renderInput('one\ntwo\nthree\nfour\nfive', { height: 2 });
  try {
    terminal.clearOutput();
    mouseEmitter.emit('mouse', { action: 'wheel_up', button: 0, x: 2, y: 1 });
    await terminal.flush();
    assert.ok(stripVTControlCharacters(terminal.output()).includes('two'));
    terminal.clearOutput();
    await terminal.input('\x1b[A');
    assert.ok(stripVTControlCharacters(terminal.output()).includes('four'));
  } finally { terminal.close(); }
});

it('lets the app copy a chat selection once without clearing the draft', { skip: process.platform !== 'linux' }, async () => {
  await withClipboardHelpers(async (directory) => {
    const copiedPath = path.join(directory, 'copied');
    await writeClipboardHelper(directory, 'wl-copy', `
      let text = '';
      process.stdin.on('data', chunk => { text += chunk; });
      process.stdin.on('end', () => require('node:fs').appendFileSync(${JSON.stringify(copiedPath)}, JSON.stringify(text) + '\\n'));
    `);
    let value = '';
    let copied = 0;
    const onCopy = () => { copied += 1; };
    clipboardEmitter.on('copy', onCopy);
    function AppInput() {
      const [draft, setDraft] = useState('abc');
      value = draft;
      useInput((input, key) => {
        if (key.ctrl && input === 'c' && !copyActiveTextSelection()) setDraft('');
      });
      return React.createElement(MultilineTextInput, {
        value: draft, onChange: setDraft, width: 30, height: 3, mode: 'chat',
      });
    }
    const terminal = await renderTerminal(React.createElement(AppInput));
    try {
      await terminal.input('\x1b[1;2D');
      await terminal.input('\x03');
      assert.equal(value, 'abc');
      for (let attempt = 0; attempt < 100 && copied === 0; attempt += 1) await delay(10);
      assert.equal(copied, 1);
      assert.equal(await fs.readFile(copiedPath, 'utf8'), '"c"\n');
      await terminal.input('\x03');
      assert.equal(value, '');
    } finally {
      terminal.close();
      clipboardEmitter.off('copy', onCopy);
    }
  });
});
