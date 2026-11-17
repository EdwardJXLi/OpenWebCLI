import type { ReactNode } from 'react';
import { PassThrough } from 'node:stream';
import { setImmediate } from 'node:timers/promises';
import { render } from 'ink';

export async function renderTerminal(node: ReactNode, columns = 80, rows = 24) {
  const stdin = Object.assign(new PassThrough(), { isTTY: true, setRawMode: () => {} });
  const stdout = Object.assign(new PassThrough(), { isTTY: true, columns, rows });
  let output = '';
  stdout.on('data', (chunk: Buffer) => { output += chunk.toString(); });
  const instance = render(node, {
    stdin, stdout, stderr: stdout, debug: true, patchConsole: false, exitOnCtrlC: false,
  });
  const flush = async () => {
    await setImmediate();
    await instance.waitUntilRenderFlush();
    await setImmediate();
  };
  await flush();
  return {
    output: () => output,
    clearOutput: () => { output = ''; },
    input: async (value: string) => { stdin.write(value); await flush(); },
    flush,
    rerender: async (next: ReactNode) => { instance.rerender(next); await flush(); },
    close: () => { instance.unmount(); stdin.destroy(); stdout.destroy(); },
  };
}
