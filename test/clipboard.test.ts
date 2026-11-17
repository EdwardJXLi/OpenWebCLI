import { it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { copyToClipboard, readClipboardImage } from '../src/tui/utils/clipboard.js';
import { clipboardPng as png, withClipboardHelpers, writeClipboardHelper } from './clipboard.js';

it('reads clipboard image bytes without changing binary data', { skip: process.platform !== 'linux' }, async () => {
  await withClipboardHelpers(async (directory) => {
    await writeClipboardHelper(directory, 'wl-paste', `
      const assert = require('node:assert/strict');
      assert.deepEqual(process.argv.slice(2), ['--type', 'image/png', '--no-newline']);
      process.stdout.write(Buffer.from('${png.toString('base64')}', 'base64'));
    `);
    const image = await readClipboardImage();
    assert.ok(image);
    assert.deepEqual(image.data, png);
    assert.equal(image.mimeType, 'image/png');
    assert.match(image.filename, /^clipboard-\d+\.png$/);
  });
});

it('falls back to X11 when Wayland cannot read an image', { skip: process.platform !== 'linux' }, async () => {
  await withClipboardHelpers(async (directory) => {
    await writeClipboardHelper(directory, 'wl-paste', 'process.exit(1);');
    await writeClipboardHelper(directory, 'xclip', `
      const assert = require('node:assert/strict');
      assert.deepEqual(process.argv.slice(2), ['-selection', 'clipboard', '-t', 'image/png', '-o']);
      process.stdout.write(Buffer.from('${png.toString('base64')}', 'base64'));
    `);
    assert.deepEqual((await readClipboardImage())?.data, png);
  });
});

it('requests JPEG when the Wayland clipboard does not offer PNG', { skip: process.platform !== 'linux' }, async () => {
  await withClipboardHelpers(async (directory) => {
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46]);
    await writeClipboardHelper(directory, 'wl-paste', `
      if (!process.argv.includes('image/jpeg')) process.exit(1);
      process.stdout.write(Buffer.from('${jpeg.toString('base64')}', 'base64'));
    `);
    const image = await readClipboardImage();
    assert.ok(image);
    assert.deepEqual(image.data, jpeg);
    assert.equal(image.mimeType, 'image/jpeg');
    assert.match(image.filename, /\.jpg$/);
  });
});

it('rejects non-image clipboard data and reports missing clipboard helpers', { skip: process.platform !== 'linux' }, async () => {
  await withClipboardHelpers(async (directory) => {
    await writeClipboardHelper(directory, 'wl-paste', "process.stdout.write('Clipboard text');");
    assert.equal(await readClipboardImage(), null);
    await fs.rm(path.join(directory, 'wl-paste'));
    await assert.rejects(readClipboardImage(), /wl-paste.*xclip/);
  });
});

it('bounds clipboard image output', { skip: process.platform !== 'linux' }, async () => {
  await withClipboardHelpers(async (directory) => {
    await writeClipboardHelper(directory, 'wl-paste', 'process.stdout.write(Buffer.alloc(21 * 1024 * 1024));');
    await assert.rejects(readClipboardImage(), /exceeds 20 MiB/);
  });
});

it('removes macOS clipboard temporary files after reading an image', { skip: process.platform !== 'linux' }, async () => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
  await withClipboardHelpers(async (directory) => {
    const capturedPath = path.join(directory, 'image-path');
    await writeClipboardHelper(directory, 'osascript', `
      const fs = require('node:fs');
      const filePath = process.argv.at(-1);
      fs.writeFileSync(${JSON.stringify(capturedPath)}, filePath);
      fs.writeFileSync(filePath, Buffer.from('${png.toString('base64')}', 'base64'));
    `);
    Object.defineProperty(process, 'platform', { ...platform, value: 'darwin' });
    try {
      assert.deepEqual((await readClipboardImage())?.data, png);
      const filePath = await fs.readFile(capturedPath, 'utf8');
      await assert.rejects(fs.stat(path.dirname(filePath)), { code: 'ENOENT' });
    } finally {
      Object.defineProperty(process, 'platform', platform);
    }
  });
});

it('reads Windows clipboard images through PowerShell in STA mode', { skip: process.platform !== 'linux' }, async () => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
  await withClipboardHelpers(async (directory) => {
    await writeClipboardHelper(directory, 'powershell.exe', `
      const assert = require('node:assert/strict');
      assert.ok(process.argv.includes('-STA'));
      process.stdout.write(Buffer.from('${png.toString('base64')}', 'base64'));
    `);
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
    try {
      assert.deepEqual((await readClipboardImage())?.data, png);
    } finally {
      Object.defineProperty(process, 'platform', platform);
    }
  });
});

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
