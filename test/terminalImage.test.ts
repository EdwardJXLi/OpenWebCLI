import { it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { deleteKittyImage, deleteKittyPlacement, placeKittyImage, renderKittyImage, supportsKittyImages } from '../src/tui/utils/terminalImage.js';
import { clipboardPng, withClipboardHelpers, writeClipboardHelper } from './clipboard.js';

const options = { columns: 40, rows: 10, imageId: 123 };
const imageUrl = `data:image/png;base64,${clipboardPng.toString('base64')}`;

it('detects Kitty graphics only on direct terminal output', () => {
  assert.equal(supportsKittyImages({ TERM: 'xterm-kitty' }, true), true);
  assert.equal(supportsKittyImages({ KITTY_WINDOW_ID: '5' }, true), true);
  assert.equal(supportsKittyImages({ TERM_PROGRAM: 'ghostty' }, true), true);
  assert.equal(supportsKittyImages({ TERM: 'xterm-kitty' }, false), false);
  assert.equal(supportsKittyImages({ TERM: 'xterm-kitty', TMUX: '/tmp/tmux' }, true), false);
  assert.equal(supportsKittyImages({ TERM: 'xterm-256color' }, true), false);
});

it('renders within the preview bounds and removes its temporary image', { skip: process.platform === 'win32' }, async () => {
  await withClipboardHelpers(async (directory) => {
    const imagePath = path.join(directory, 'image-path');
    await writeClipboardHelper(directory, 'kitten', `
      const assert = require('node:assert/strict');
      const fs = require('node:fs');
      assert.ok(process.argv.includes('--stdin=no'));
      assert.ok(process.argv.includes('--transfer-mode=stream'));
      assert.ok(process.argv.includes('--place=40x10@0x0'));
      assert.ok(process.argv.includes('--use-window-size=40,10,320,160'));
      assert.ok(process.argv.includes('--unicode-placeholder'));
      assert.ok(process.argv.includes('--image-id=123'));
      const filePath = process.argv.at(-1);
      assert.deepEqual(fs.readFileSync(filePath), Buffer.from('${clipboardPng.toString('base64')}', 'base64'));
      fs.writeFileSync(${JSON.stringify(imagePath)}, filePath);
      process.stdout.write(${JSON.stringify('\x1b_Ga=T,U=1,s=8,v=32,i=123,m=0;AAAA\x1b\\\x1b[38:2:0:0:123m\x1b7\x1b[1;0H\u{10eeee}\u0305\u0305\u0305\n\r\x1b[0C\u{10eeee}\u030d\u0305\u0305\x1b[39m\x1b8')});
    `);
    const rendered = await renderKittyImage(imageUrl, options);
    assert.equal(rendered.graphics, '\x1b_Ga=T,U=1,s=8,v=32,i=123,m=0,q=2;AAAA\x1b\\');
    assert.deepEqual(rendered.lines, [
      '\x1b[38;2;0;0;123m\u{10eeee}\u0305\u0305\u0305\x1b[39m',
      '\x1b[38;2;0;0;123m\u{10eeee}\u030d\u0305\u0305\x1b[39m',
    ]);
    assert.deepEqual([rendered.columns, rendered.rows, rendered.pixelWidth, rendered.pixelHeight], [1, 2, 8, 32]);
    const direct = await renderKittyImage(imageUrl, { ...options, placement: 'direct' });
    assert.equal(direct.graphics, '\x1b_Ga=t,s=8,v=32,i=123,m=0,q=2;AAAA\x1b\\');
    assert.deepEqual(direct.lines, [' ', ' ']);
    assert.deepEqual([direct.columns, direct.rows, direct.pixelWidth, direct.pixelHeight], [1, 2, 8, 32]);
    const filePath = await fs.readFile(imagePath, 'utf8');
    await assert.rejects(fs.stat(path.dirname(filePath)), { code: 'ENOENT' });
    assert.equal(deleteKittyImage(123), '\x1b_Ga=d,d=I,i=123,q=2\x1b\\');
  });
});

it('places only the visible source pixels and deletes the placement without freeing its image', () => {
  const placement = {
    imageId: 123, columns: 40, rows: 3, x: 6, y: 2,
    pixelWidth: 320, pixelHeight: 160, sourceY: 48, sourceHeight: 48,
  };
  assert.equal(placeKittyImage(placement), '\x1b7\x1b[3;7H\x1b_Ga=p,i=123,p=1,q=2,C=1,c=40,r=3,x=0,y=48,w=320,h=48\x1b\\\x1b8');
  assert.equal(deleteKittyPlacement(123), '\x1b_Ga=d,d=i,i=123,p=1,q=2\x1b\\');
  assert.throws(() => placeKittyImage({ ...placement, sourceY: 120 }), /dimensions/);
  assert.throws(() => placeKittyImage({ ...placement, x: -1 }), /dimensions/);
});

it('reports failed decodes even when kitten exits successfully and cleans up files', { skip: process.platform === 'win32' }, async () => {
  await withClipboardHelpers(async (directory) => {
    const imagePath = path.join(directory, 'image-path');
    await writeClipboardHelper(directory, 'kitten', `
      require('node:fs').writeFileSync(${JSON.stringify(imagePath)}, process.argv.at(-1));
      process.stderr.write('Failed to process image');
    `);
    await assert.rejects(renderKittyImage(imageUrl, options), /decode/);
    const filePath = await fs.readFile(imagePath, 'utf8');
    await assert.rejects(fs.stat(path.dirname(filePath)), { code: 'ENOENT' });
  });
});

it('rejects unsupported sources and invalid preview bounds', async () => {
  await assert.rejects(renderKittyImage('https://example.invalid/image.png', options), /cannot be previewed/);
  await assert.rejects(renderKittyImage(imageUrl, { ...options, columns: 0 }), /dimensions/);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(renderKittyImage(imageUrl, { ...options, signal: controller.signal }), { name: 'AbortError' });
});

it('reports a missing Kitty image helper', { skip: process.platform === 'win32' }, async () => {
  await withClipboardHelpers(async () => {
    await assert.rejects(renderKittyImage(imageUrl, options), /requires kitten/);
  });
});

it('cancels a pending renderer and removes its temporary image', { skip: process.platform === 'win32' }, async () => {
  await withClipboardHelpers(async (directory) => {
    const imagePath = path.join(directory, 'image-path');
    await writeClipboardHelper(directory, 'kitten', `
      require('node:fs').writeFileSync(${JSON.stringify(imagePath)}, process.argv.at(-1));
      setTimeout(() => {}, 10000);
    `);
    const controller = new AbortController();
    const pending = renderKittyImage(imageUrl, { ...options, signal: controller.signal });
    const rejected = assert.rejects(pending, { name: 'AbortError' });
    let filePath: string | undefined;
    for (let attempt = 0; attempt < 100 && !filePath; attempt += 1) {
      filePath = await fs.readFile(imagePath, 'utf8').catch(() => undefined);
      if (!filePath) await delay(10);
    }
    controller.abort();
    await rejected;
    assert.ok(filePath);
    await assert.rejects(fs.stat(path.dirname(filePath)), { code: 'ENOENT' });
  });
});
