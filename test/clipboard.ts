import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export const clipboardPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==', 'base64');

export async function withClipboardHelpers(action: (directory: string) => Promise<void>) {
  const previousPath = process.env.PATH;
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'owcli-clipboard-'));
  process.env.PATH = directory;
  try {
    await action(directory);
  } finally {
    if (previousPath === undefined) delete process.env.PATH;
    else process.env.PATH = previousPath;
    await fs.rm(directory, { recursive: true, force: true });
  }
}

export async function writeClipboardHelper(directory: string, name: string, script: string) {
  await fs.writeFile(path.join(directory, name), `#!${process.execPath}\n${script}\n`, { mode: 0o700 });
}
