import { execFile, spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export const clipboardEmitter = new EventEmitter();
clipboardEmitter.setMaxListeners(16);

interface ActiveTextSelection {
  id: symbol;
  copy: () => boolean;
}

let activeTextSelection: ActiveTextSelection | null = null;

export function setActiveTextSelection(
  id: symbol,
  copy: (() => boolean) | null,
): void {
  if (copy === null) {
    if (activeTextSelection?.id === id) {
      activeTextSelection = null;
    }
    return;
  }
  activeTextSelection = { id, copy };
}

export function copyActiveTextSelection(): boolean {
  if (!activeTextSelection) {
    return false;
  }
  return activeTextSelection.copy();
}

export async function copySelectionToClipboard(text: string): Promise<boolean> {
  const ok = await copyToClipboard(text);
  clipboardEmitter.emit('copy', ok);
  return ok;
}

export interface ClipboardImage {
  data: Buffer;
  mimeType: string;
  filename: string;
}

const MAX_CLIPBOARD_IMAGE_BYTES = 20 * 1024 * 1024;

async function readClipboardCommand(cmd: string, args: string[]): Promise<{
  available: boolean;
  data: Buffer | null;
}> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, {
      encoding: 'buffer', timeout: 3_000,
      maxBuffer: MAX_CLIPBOARD_IMAGE_BYTES, windowsHide: true,
    }, (error, stdout) => {
      if (error?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
        reject(new Error('Clipboard image exceeds 20 MiB.'));
      } else if (error?.killed) {
        reject(new Error('Reading the clipboard timed out.'));
      } else {
        resolve({ available: error?.code !== 'ENOENT', data: error ? null : stdout });
      }
    });
  });
}

function clipboardImage(data: Buffer): ClipboardImage | null {
  let mimeType: string;
  let extension: string;
  if (data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
    mimeType = 'image/png'; extension = 'png';
  } else if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) {
    mimeType = 'image/jpeg'; extension = 'jpg';
  } else if (['GIF87a', 'GIF89a'].includes(data.subarray(0, 6).toString('ascii'))) {
    mimeType = 'image/gif'; extension = 'gif';
  } else if (data.subarray(0, 4).toString('ascii') === 'RIFF' && data.subarray(8, 12).toString('ascii') === 'WEBP') {
    mimeType = 'image/webp'; extension = 'webp';
  } else {
    return null;
  }
  return { data, mimeType, filename: `clipboard-${Date.now()}.${extension}` };
}

export async function readClipboardImage(): Promise<ClipboardImage | null> {
  if (process.platform === 'darwin') {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'owcli-clipboard-'));
    const filePath = path.join(directory, 'image.png');
    try {
      const script = `on run argv
  set imageData to the clipboard as «class PNGf»
  set outputFile to open for access POSIX file (item 1 of argv) with write permission
  try
    set eof of outputFile to 0
    write imageData to outputFile
    close access outputFile
  on error errorMessage number errorNumber
    close access outputFile
    error errorMessage number errorNumber
  end try
end run`;
      const result = await readClipboardCommand('osascript', ['-e', script, filePath]);
      if (!result.available) throw new Error('Image paste requires osascript on macOS.');
      if (result.data === null) return null;
      if ((await fs.stat(filePath)).size > MAX_CLIPBOARD_IMAGE_BYTES) {
        throw new Error('Clipboard image exceeds 20 MiB.');
      }
      return clipboardImage(await fs.readFile(filePath));
    } finally {
      await fs.rm(directory, { recursive: true, force: true });
    }
  }

  const windowsScript = `Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$image = [System.Windows.Forms.Clipboard]::GetImage()
if ($null -ne $image) {
  $stream = New-Object System.IO.MemoryStream
  try {
    $image.Save($stream, [System.Drawing.Imaging.ImageFormat]::Png)
    $bytes = $stream.ToArray()
    [Console]::OpenStandardOutput().Write($bytes, 0, $bytes.Length)
  } finally {
    $stream.Dispose()
    $image.Dispose()
  }
}`;
  const mimeTypes = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
  const candidates = process.platform === 'win32'
    ? [{ cmd: 'powershell.exe', args: ['-NoProfile', '-STA', '-NonInteractive', '-Command', windowsScript] }]
    : [
        ...mimeTypes.map((mimeType) => ({ cmd: 'wl-paste', args: ['--type', mimeType, '--no-newline'] })),
        ...mimeTypes.map((mimeType) => ({ cmd: 'xclip', args: ['-selection', 'clipboard', '-t', mimeType, '-o'] })),
      ];
  let available = false;
  for (const candidate of candidates) {
    const result = await readClipboardCommand(candidate.cmd, candidate.args);
    available ||= result.available;
    if (result.data) {
      const image = clipboardImage(result.data);
      if (image) return image;
    }
  }
  if (!available) {
    throw new Error(process.platform === 'win32'
      ? 'Image paste requires Windows PowerShell.'
      : 'Image paste requires wl-paste (Wayland) or xclip (X11).');
  }
  return null;
}

export async function copyToClipboard(text: string): Promise<boolean> {
  // Always emit OSC 52 escape sequence for terminal emulators that support it
  if (process.stdout.isTTY) {
    const b64 = Buffer.from(text, 'utf8').toString('base64');
    process.stdout.write(`\x1b]52;c;${b64}\x07`);
  }

  const candidates: Array<{ cmd: string; args: string[] }> =
    process.platform === 'darwin'
      ? [{ cmd: 'pbcopy', args: [] }]
      : process.platform === 'win32'
        ? [{ cmd: 'clip', args: [] }]
        : [
            { cmd: 'wl-copy', args: [] },
            { cmd: 'xclip', args: ['-selection', 'clipboard'] },
            { cmd: 'xsel', args: ['--clipboard', '--input'] },
          ];

  for (const candidate of candidates) {
    const ok = await new Promise<boolean>((resolve) => {
      try {
        const proc = spawn(candidate.cmd, candidate.args, {
          stdio: ['pipe', 'ignore', 'ignore'],
        });
        proc.on('error', () => resolve(false));
        proc.stdin.on('error', () => resolve(false));
        proc.on('exit', (code) => resolve(code === 0));
        proc.stdin.end(text);
      } catch {
        resolve(false);
      }
    });
    if (ok) {
      return true;
    }
  }

  return Boolean(process.stdout.isTTY);
}
