import { spawn } from 'node:child_process';

export function buildOAuthLoginUrl(baseUrl: string, provider: string): string {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  return `${cleanBase}/oauth/${encodeURIComponent(provider)}/login`;
}

export function openExternalUrl(url: string): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      let command: string;
      let args: string[];

      if (process.platform === 'darwin') {
        command = 'open';
        args = [url];
      } else if (process.platform === 'win32') {
        command = 'cmd';
        args = ['/c', 'start', '', url];
      } else {
        command = 'xdg-open';
        args = [url];
      }

      const child = spawn(command, args, {
        detached: true,
        stdio: 'ignore',
      });
      child.once('error', () => resolve(false));
      child.once('spawn', () => {
        child.unref();
        resolve(true);
      });
    } catch {
      resolve(false);
    }
  });
}

export function extractTokenFromInput(rawInput: string): string {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return '';
  }

  // Handle pasted Cookie header or `token=<jwt>` snippet
  const cookieMatch = trimmed.match(/(?:^|;\s*)token=([^;\s]+)/);
  if (cookieMatch?.[1]) {
    return cookieMatch[1];
  }

  // Handle pasted Bearer prefix
  if (/^bearer\s+/i.test(trimmed)) {
    return trimmed.replace(/^bearer\s+/i, '').trim();
  }

  return trimmed;
}
