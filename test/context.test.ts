import { it } from 'node:test';
import assert from 'node:assert/strict';
import { stdin, stderr } from 'node:process';
import { promptSecret } from '../src/cli/context.js';

it('preserves password whitespace and split UTF-8 characters', async (t) => {
  const ttyDescriptor = Object.getOwnPropertyDescriptor(stdin, 'isTTY');
  const rawDescriptor = Object.getOwnPropertyDescriptor(stdin, 'setRawMode');
  const rawChanges: boolean[] = [];
  Object.defineProperty(stdin, 'isTTY', { value: true, configurable: true });
  Object.defineProperty(stdin, 'setRawMode', {
    configurable: true,
    value: (raw: boolean) => { rawChanges.push(raw); return stdin; },
  });
  t.mock.method(stdin, 'resume', () => stdin);
  t.mock.method(stdin, 'pause', () => stdin);
  t.mock.method(stderr, 'write', () => true);
  try {
    const first = promptSecret('Password');
    const encoded = Buffer.from('  p🌍ass  ');
    stdin.emit('data', encoded.subarray(0, 4));
    stdin.emit('data', encoded.subarray(4));
    stdin.emit('data', Buffer.from('\r'));
    assert.equal(await first, '  p🌍ass  ');
    assert.deepEqual(rawChanges, [true, false]);

    const second = promptSecret('Password');
    stdin.emit('data', Buffer.from('e🌍\u007fz\r'));
    assert.equal(await second, 'ez');
  } finally {
    if (ttyDescriptor) Object.defineProperty(stdin, 'isTTY', ttyDescriptor);
    else Reflect.deleteProperty(stdin, 'isTTY');
    if (rawDescriptor) Object.defineProperty(stdin, 'setRawMode', rawDescriptor);
    else Reflect.deleteProperty(stdin, 'setRawMode');
  }
});
