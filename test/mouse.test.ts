import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  extractSgrMouseEvents,
  isSgrMouseInput,
  parseSgrMouseEvent,
} from '../src/tui/utils/mouse.js';

describe('SGR mouse parser', () => {
  it('parses wheel up, wheel down, and left click events', () => {
    assert.deepEqual(parseSgrMouseEvent('\x1b[<64;42;12M'), {
      action: 'wheel_up',
      button: 64,
      x: 42,
      y: 12,
    });
    assert.deepEqual(parseSgrMouseEvent('[<65;10;8M'), {
      action: 'wheel_down',
      button: 65,
      x: 10,
      y: 8,
    });
    assert.deepEqual(parseSgrMouseEvent('\x1b[<0;15;9M'), {
      action: 'press',
      button: 0,
      x: 15,
      y: 9,
    });
    assert.deepEqual(parseSgrMouseEvent('\x1b[<32;15;9M'), {
      action: 'motion',
      button: 0,
      x: 15,
      y: 9,
    });
    assert.equal(isSgrMouseInput('[<0;15;9m'), true);
    assert.equal(isSgrMouseInput('hello'), false);
  });

  it('extracts SGR mouse sequences while preserving keyboard bytes', () => {
    const res = extractSgrMouseEvents('ab\x1b[<65;10;10M\x1b[A');
    assert.equal(res.passthrough, 'ab\x1b[A');
    assert.deepEqual(res.events, [
      { action: 'wheel_down', button: 65, x: 10, y: 10 },
    ]);
  });
});
