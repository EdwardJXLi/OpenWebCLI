import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';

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
