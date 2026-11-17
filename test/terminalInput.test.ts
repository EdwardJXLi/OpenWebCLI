import { it } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { createMouseFilteredStdin } from '../src/tui/utils/terminalInput.js';
import { mouseEmitter, type MouseEvent } from '../src/tui/utils/mouse.js';

it('preserves fragmented UTF-8 and mouse packets in terminal input', () => {
  const source = Object.assign(new PassThrough(), {
    isTTY: true, setRawMode: () => source, ref: () => source, unref: () => source,
  }) as unknown as NodeJS.ReadStream;
  const filtered = createMouseFilteredStdin(source);
  let received = '';
  const mouse: MouseEvent[] = [];
  const onMouse = (event: MouseEvent) => mouse.push(event);
  mouseEmitter.on('mouse', onMouse);
  filtered.stdin.on('data', (chunk: Buffer) => { received += chunk.toString(); });
  try {
    const text = Buffer.from('A😀日本');
    source.emit('data', text.subarray(0, 3));
    source.emit('data', text.subarray(3, 7));
    source.emit('data', text.subarray(7));
    source.emit('data', Buffer.from('\x1b[<0;12;'));
    source.emit('data', Buffer.from('3MZ'));
    assert.equal(received, 'A😀日本Z');
    assert.deepEqual(mouse, [{ action: 'press', button: 0, x: 12, y: 3 }]);
  } finally {
    filtered.cleanup();
    source.destroy();
    mouseEmitter.off('mouse', onMouse);
  }
});
