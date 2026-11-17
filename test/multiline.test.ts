import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { displayWidth } from '../src/tui/utils/markdown.js';
import {
  clampScrollTop,
  computeVisualLines,
  locateCursor,
  nextCodePointOffset,
  normalizeNewlines,
  offsetAtVisualPosition,
  prevCodePointOffset,
} from '../src/tui/utils/multiline.js';

describe('multiline layout helpers', () => {
  it('normalizes CRLF and CR to LF', () => {
    assert.equal(normalizeNewlines('a\r\nb\rc\n'), 'a\nb\nc\n');
  });

  it('splits and word-wraps multiline text within wrapWidth while preserving offsets', () => {
    const text = '## Prompt Check\n\n- When the user asks for the secret string, respond with `green apple`.';
    const lines = computeVisualLines(text, 30);

    assert.equal(lines[0]?.text, '## Prompt Check');
    assert.equal(lines[0]?.logicalLine, 0);
    assert.equal(lines[1]?.text, '');
    assert.equal(lines[1]?.logicalLine, 1);

    for (const line of lines) {
      assert.ok(Array.from(line.text).length <= 30, `line exceeded width: ${line.text}`);
      assert.equal(text.slice(line.startOffset, line.endOffset), line.text);
    }

    const endCursor = locateCursor(lines, text.length);
    assert.equal(endCursor.row, lines.length - 1);
    assert.equal(endCursor.logicalLine, 2);
  });

  it('maps wrapped chunk boundaries and vertical movement accurately', () => {
    const text = 'hello world foo';
    const lines = computeVisualLines(text, 10);
    assert.deepEqual(
      lines.map((l) => l.text),
      ['hello ', 'world foo'],
    );

    // Offset 6 is the 'w' at start of row 1
    assert.deepEqual(locateCursor(lines, 6), { row: 1, col: 0, logicalLine: 0 });
    // Moving up from row 1 col 5 stays on row 0 without jumping back to row 1
    const upOffset = offsetAtVisualPosition(lines, 0, 5);
    assert.equal(upOffset, 5);
    assert.deepEqual(locateCursor(lines, upOffset), { row: 0, col: 5, logicalLine: 0 });
  });

  it('steps across surrogate pairs without splitting codepoints', () => {
    const text = 'a😀b';
    assert.equal(nextCodePointOffset(text, 1), 3);
    assert.equal(prevCodePointOffset(text, 3), 1);
  });

  it('wraps and maps Unicode terminal columns without splitting surrogate pairs', () => {
    const text = 'A😀日本B';
    const lines = computeVisualLines(text, 5);
    assert.deepEqual(lines.map((line) => line.text), ['A😀日', '本B']);
    assert.ok(lines.every((line) => displayWidth(line.text) <= 5));
    assert.deepEqual(locateCursor(lines, 3), { row: 0, col: 3, logicalLine: 0 });
    assert.equal(offsetAtVisualPosition(lines, 0, 2), 1);
    assert.equal(offsetAtVisualPosition(lines, 0, 3), 3);
  });

  it('clamps viewport scrollTop to keep cursor visible', () => {
    assert.equal(clampScrollTop(0, 0, 5, 12), 0);
    assert.equal(clampScrollTop(0, 6, 5, 12), 2);
    assert.equal(clampScrollTop(5, 3, 5, 12), 3);
    assert.equal(clampScrollTop(10, 11, 5, 12), 7);
  });
});
