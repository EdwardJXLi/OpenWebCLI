import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

export function supportsKittyImages(
  env: NodeJS.ProcessEnv = process.env,
  isTTY = Boolean(process.stdout.isTTY),
): boolean {
  if (!isTTY || env.TMUX || env.STY) return false;
  return Boolean(env.KITTY_WINDOW_ID) || env.TERM === 'xterm-kitty' ||
    env.TERM === 'xterm-ghostty' || env.TERM_PROGRAM === 'ghostty';
}

export interface KittyImageOptions {
  columns: number;
  rows: number;
  imageId: number;
  placement?: 'unicode' | 'direct';
  signal?: AbortSignal;
}

export interface KittyImage {
  graphics: string;
  lines: string[];
  columns: number;
  rows: number;
  pixelWidth: number;
  pixelHeight: number;
}

export interface KittyPlacementOptions {
  imageId: number;
  columns: number;
  rows: number;
  x: number;
  y: number;
  pixelWidth: number;
  pixelHeight: number;
  sourceY: number;
  sourceHeight: number;
}

export function deleteKittyImage(imageId: number): string {
  if (!Number.isInteger(imageId) || imageId < 1 || imageId > 0xffffffff) {
    throw new Error('Invalid image ID.');
  }
  return `\x1b_Ga=d,d=I,i=${imageId},q=2\x1b\\`;
}

export function deleteKittyPlacement(imageId: number): string {
  deleteKittyImage(imageId);
  return `\x1b_Ga=d,d=i,i=${imageId},p=1,q=2\x1b\\`;
}

export function placeKittyImage(options: KittyPlacementOptions): string {
  const { imageId, columns, rows, x, y, pixelWidth, pixelHeight, sourceY, sourceHeight } = options;
  deleteKittyImage(imageId);
  if (![columns, rows, x, y, pixelWidth, pixelHeight, sourceY, sourceHeight].every(Number.isInteger) ||
      columns < 1 || rows < 1 || x < 0 || y < 0 || pixelWidth < 1 || pixelHeight < 1 ||
      sourceY < 0 || sourceHeight < 1 || sourceY + sourceHeight > pixelHeight) {
    throw new Error('Invalid image placement dimensions.');
  }
  return `\x1b7\x1b[${y + 1};${x + 1}H\x1b_Ga=p,i=${imageId},p=1,q=2,C=1,c=${columns},r=${rows},x=0,y=${sourceY},w=${pixelWidth},h=${sourceHeight}\x1b\\\x1b8`;
}

export async function renderKittyImage(dataUrl: string, options: KittyImageOptions): Promise<KittyImage> {
  options.signal?.throwIfAborted();
  deleteKittyImage(options.imageId);
  const { columns, rows, imageId } = options;
  if (![columns, rows].every(Number.isInteger) || columns < 1 || rows < 1) {
    throw new Error('Invalid image preview dimensions.');
  }
  if (dataUrl.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4 + 64) {
    throw new Error('Image preview exceeds 20 MiB.');
  }
  const match = /^data:image\/(png|jpeg|gif|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl);
  if (!match) throw new Error('This image cannot be previewed.');
  const bytes = Buffer.from(match[2]!, 'base64');
  if (bytes.length === 0) throw new Error('This image cannot be previewed.');
  if (bytes.length > MAX_IMAGE_BYTES) {
    throw new Error('Image preview exceeds 20 MiB.');
  }
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'owcli-preview-'));
  const filePath = path.join(directory, `image.${match[1]}`);
  try {
    await fs.writeFile(filePath, bytes, { mode: 0o600 });
    options.signal?.throwIfAborted();
    const output = await new Promise<KittyImage>((resolve, reject) => {
      execFile('kitten', [
        'icat', '--stdin=no', '--transfer-mode=stream', '--passthrough=none',
        `--use-window-size=${columns},${rows},${columns * 8},${rows * 16}`,
        `--place=${columns}x${rows}@0x0`, `--image-id=${imageId}`,
        '--unicode-placeholder', '--loop=0', '--scale-up', filePath,
      ], { encoding: 'utf8', timeout: 5_000, maxBuffer: 32 * 1024 * 1024, signal: options.signal, windowsHide: true }, (error, stdout) => {
        if (error) {
          if (error.name === 'AbortError') reject(error);
          else if (error.code === 'ENOENT') reject(new Error('Image preview requires kitten from Kitty.'));
          else reject(new Error('Could not render the attached image.'));
          return;
        }
        // icat can report decoding errors on stderr while returning a zero exit status.
        const commands = stdout.match(/\x1b_G[^\x1b]*\x1b\\/g);
        if (!commands) {
          reject(new Error('Could not decode the attached image.'));
          return;
        }
        // Protocol replies must not enter the application's keyboard input stream.
        const graphics = commands.map((command) => command.replace(
          /^\x1b_G([^;\x1b]*)/,
          (_sequence, controls: string) => {
            const fields = controls.split(',')
              .filter((field) => !field.startsWith('q=') && (options.placement !== 'direct' || !field.startsWith('U=')))
              .map((field) => options.placement === 'direct' && field === 'a=T' ? 'a=t' : field);
            return `\x1b_G${fields.join(',')},q=2`;
          },
        )).join('');
        const text = stdout.replace(/\x1b_G[^\x1b]*\x1b\\/g, '');
        const lines: string[] = [];
        let color = '';
        for (const token of text.matchAll(/\x1b\[38[;:](?:2[;:]\d+[;:]\d+[;:]\d+|5[;:]\d+)m|(?:\u{10eeee}\p{M}*)+/gu)) {
          if (token[0].startsWith('\x1b')) {
            color = token[0].replaceAll(':', ';');
          } else {
            if (!color || Array.from(token[0]).filter((point) => point === '\u{10eeee}').length > columns) {
              reject(new Error('Could not decode the image preview rows.'));
              return;
            }
            lines.push(`${color}${token[0]}\x1b[39m`);
          }
        }
        if (lines.length === 0 || lines.length > rows) {
          reject(new Error('Could not decode the image preview rows.'));
          return;
        }
        const header = commands[0]!.slice(3).split(';', 1)[0]!;
        const controls = new Map(header.split(',').map((field) => field.split('=', 2) as [string, string]));
        const pixelWidth = Number(controls.get('s'));
        const pixelHeight = Number(controls.get('v'));
        if (![pixelWidth, pixelHeight].every(Number.isInteger) || pixelWidth < 1 || pixelHeight < 1) {
          reject(new Error('Could not determine image preview dimensions.'));
          return;
        }
        const actualColumns = Math.max(...lines.map((line) => (line.match(/\u{10eeee}/gu) ?? []).length));
        resolve({
          graphics,
          lines: options.placement === 'direct' ? lines.map(() => ' '.repeat(actualColumns)) : lines,
          columns: actualColumns,
          rows: lines.length,
          pixelWidth,
          pixelHeight,
        });
      });
    });
    options.signal?.throwIfAborted();
    return output;
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}
