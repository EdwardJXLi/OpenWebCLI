import { EventEmitter } from 'node:events';

export type MouseAction = 'wheel_up' | 'wheel_down' | 'press' | 'release' | 'motion';

export interface MouseEvent {
  action: MouseAction;
  button: number;
  x: number; // 1-based column
  y: number; // 1-based row
}

const SGR_MOUSE_EXACT_RE = /^\x1b?\[<(\d+);(\d+);(\d+)([Mm])$/;
const SGR_MOUSE_GLOBAL_RE = /\x1b\[<(\d+);(\d+);(\d+)([Mm])/g;

export const mouseEmitter = new EventEmitter();
mouseEmitter.setMaxListeners(32);

export function isSgrMouseInput(raw: string): boolean {
  return SGR_MOUSE_EXACT_RE.test(raw);
}

export function parseSgrMouseEvent(raw: string): MouseEvent | null {
  const match = SGR_MOUSE_EXACT_RE.exec(raw);
  if (!match) {
    return null;
  }

  const code = Number.parseInt(match[1]!, 10);
  const x = Number.parseInt(match[2]!, 10);
  const y = Number.parseInt(match[3]!, 10);
  const suffix = match[4]!;

  // Wheel / extra buttons (bit 6 = 64)
  if ((code & 64) !== 0) {
    const wheelDir = code & 0b11;
    if (wheelDir === 0) {
      return { action: 'wheel_up', button: 64, x, y };
    }
    if (wheelDir === 1) {
      return { action: 'wheel_down', button: 65, x, y };
    }
    return { action: 'motion', button: code, x, y };
  }

  // Motion / drag events (bit 5 = 32) must never be treated as clicks
  if ((code & 32) !== 0) {
    return { action: 'motion', button: code & 0b11, x, y };
  }

  const button = code & 0b11;
  return {
    action: suffix === 'm' ? 'release' : 'press',
    button,
    x,
    y,
  };
}

export function extractSgrMouseEvents(chunk: string): {
  passthrough: string;
  events: MouseEvent[];
} {
  const events: MouseEvent[] = [];
  const passthrough = chunk.replace(SGR_MOUSE_GLOBAL_RE, (full) => {
    const parsed = parseSgrMouseEvent(full);
    if (parsed) {
      events.push(parsed);
      return '';
    }
    return full;
  });
  return { passthrough, events };
}
