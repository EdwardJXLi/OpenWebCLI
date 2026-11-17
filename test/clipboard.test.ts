import { it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { copyToClipboard } from '../src/tui/utils/clipboard.js';

it('handles closed clipboard input and tries another helper', { skip: process.platform !== 'linux' }, async () => {
  const previousPath = process.env.PATH;
  const ttyDescriptor = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'owcli-clipboard-'));
  process.env.PATH = tmpDir;
  Object.defineProperty(process.stdout, 'isTTY', { value: false, configurable: true });
  const copiedPath = path.join(tmpDir, 'copied.txt');
  const text = 'Clipboard content\n'.repeat(100_000);
  try {
    await fs.writeFile(path.join(tmpDir, 'wl-copy'), '#!/bin/sh\nexec 0<&-\n/bin/sleep 0.05\nexit 1\n', { mode: 0o700 });
    await fs.writeFile(path.join(tmpDir, 'xclip'), `#!${process.execPath}\nimport fs from 'node:fs';\nconst chunks=[];process.stdin.on('data',chunk=>chunks.push(chunk));process.stdin.on('end',()=>fs.writeFileSync(${JSON.stringify(copiedPath)},Buffer.concat(chunks)));\n`, { mode: 0o700 });
    assert.equal(await copyToClipboard(text), true);
    assert.equal(await fs.readFile(copiedPath, 'utf8'), text);
    await fs.rm(path.join(tmpDir, 'xclip'));
    assert.equal(await copyToClipboard(text), false);
  } finally {
    if (previousPath === undefined) delete process.env.PATH;
    else process.env.PATH = previousPath;
    if (ttyDescriptor) Object.defineProperty(process.stdout, 'isTTY', ttyDescriptor);
    else Reflect.deleteProperty(process.stdout, 'isTTY');
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
