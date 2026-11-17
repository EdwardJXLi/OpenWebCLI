import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import React, { useState } from 'react';
import {
  computeInputViewWindow,
  isPointInInputRect,
  normalizeTextSelection,
  resolveMouseTextOffset,
  resolveMouseTextSelection,
  TextInput,
} from '../src/tui/components/TextInput.js';
import { renderTerminal } from './terminal.js';
import {
  copyActiveTextSelection,
  setActiveTextSelection,
} from '../src/tui/utils/clipboard.js';

describe('TextInput view window and selection helpers', () => {
  it('computes view window for empty, unfocused, and scrolled inputs', () => {
    assert.deepEqual(computeInputViewWindow('', 0, 20, true), {
      viewStart: 0,
      viewEnd: 0,
    });
    assert.deepEqual(computeInputViewWindow('x'.repeat(15), 0, 10, false), {
      viewStart: 0,
      viewEnd: 9,
    });
    assert.deepEqual(computeInputViewWindow('x'.repeat(8), 8, 10, true), {
      viewStart: 0,
      viewEnd: 8,
    });
    assert.deepEqual(computeInputViewWindow('x'.repeat(10), 10, 10, true, 0), {
      viewStart: 1,
      viewEnd: 10,
    });
    // Keeps prevViewStart stable while cursor remains inside visible window
    assert.deepEqual(computeInputViewWindow('x'.repeat(20), 14, 10, true, 12), {
      viewStart: 12,
      viewEnd: 20,
    });
    // Scrolls left when cursor moves before prevViewStart
    assert.deepEqual(computeInputViewWindow('x'.repeat(20), 9, 10, true, 12), {
      viewStart: 9,
      viewEnd: 19,
    });
  });

  it('hit-tests 1-based mouse coordinates against 0-based InputRect', () => {
    const rect = { x: 4, y: 10, width: 20, height: 1 };
    assert.equal(isPointInInputRect(rect, 5, 11), true);
    assert.equal(isPointInInputRect(rect, 24, 11), true);
    assert.equal(isPointInInputRect(rect, 4, 11), false);
    assert.equal(isPointInInputRect(rect, 25, 11), false);
    assert.equal(isPointInInputRect(rect, 10, 10), false);
    assert.equal(isPointInInputRect(rect, 10, 12), false);
    assert.equal(isPointInInputRect({ x: 0, y: 0, width: 0, height: 1 }, 1, 1), false);
  });

  it('resolves mouse offsets and forward/backward selections with horizontal scroll', () => {
    const rect = { x: 2, y: 5, width: 12, height: 1 }; // 1-based x: 3..14
    assert.equal(resolveMouseTextOffset(rect, 3, 0, 'x'.repeat(20)), 0);
    assert.equal(resolveMouseTextOffset(rect, 8, 4, 'x'.repeat(20)), 9);
    assert.equal(resolveMouseTextOffset(rect, 2, 4, 'x'.repeat(20)), 4);
    assert.equal(resolveMouseTextOffset(rect, 50, 4, 'x'.repeat(10)), 10);

    const forward = resolveMouseTextSelection(rect, 2, 9, 0, 'x'.repeat(15));
    assert.deepEqual(forward, { anchor: 2, focus: 6 });
    assert.deepEqual(normalizeTextSelection(forward), { start: 2, end: 6 });

    const backward = resolveMouseTextSelection(rect, 9, 5, 0, 'x'.repeat(15));
    assert.deepEqual(backward, { anchor: 9, focus: 2 });
    assert.deepEqual(normalizeTextSelection(backward), { start: 2, end: 9 });
  });

  it('maps terminal columns to whole Unicode characters in scrolled inputs', () => {
    const text = 'A😀日本B';
    const rect = { x: 0, y: 0, width: 8, height: 1 };
    assert.equal(resolveMouseTextOffset(rect, 3, 0, text), 1);
    assert.equal(resolveMouseTextOffset(rect, 4, 0, text), 3);
    const window = computeInputViewWindow(text, text.length, 5);
    assert.equal(text.slice(window.viewStart, window.viewEnd), '本B');
    assert.equal(text.slice(window.viewStart, window.viewEnd).isWellFormed(), true);
  });

  it('tracks active text selection registry per input instance', () => {
    const idA = Symbol('A');
    const idB = Symbol('B');

    assert.equal(copyActiveTextSelection(), false);

    let copied = '';
    setActiveTextSelection(idA, () => {
      copied = 'alpha';
      return true;
    });
    setActiveTextSelection(idB, () => {
      copied = 'beta';
      return true;
    });

    // Clearing idA must not clear idB
    setActiveTextSelection(idA, null);
    assert.equal(copyActiveTextSelection(), true);
    assert.equal(copied, 'beta');

    setActiveTextSelection(idB, null);
    assert.equal(copyActiveTextSelection(), false);
  });
});

describe('TextInput keyboard editing', () => {
  for (const [initial, keys, expected] of [
    ['A😀', ['\x7f'], 'A'],
    ['abc', ['\x1b[D', '\x1b[3~'], 'ab'],
    ['A😀B', ['\x1b[D', '\x1b[D', 'x'], 'Ax😀B'],
    ['😀B', ['\x1b[H', '\x1b[3~'], 'B'],
  ] as const) {
    it(`edits ${JSON.stringify(initial)} without splitting characters`, async () => {
      let value = initial as string;
      function Input() {
        const [draft, setDraft] = useState(initial as string);
        value = draft;
        return React.createElement(TextInput, { value: draft, onChange: setDraft, maxWidth: 20 });
      }
      const terminal = await renderTerminal(React.createElement(Input));
      try {
        for (const key of keys) await terminal.input(key);
        assert.equal(value, expected);
        assert.equal(value.isWellFormed(), true);
      } finally {
        terminal.close();
      }
    });
  }
});
