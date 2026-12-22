import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { OpenWebUIClient } from '../api/client.js';

export async function browserLogin(
  client: OpenWebUIClient,
  provider: string,
  showUrl: (url: string) => void,
  cancel?: AbortSignal,
) {
  const timeout = AbortSignal.timeout(600_000);
  const signal = cancel ? AbortSignal.any([cancel, timeout]) : timeout;
  const state = randomBytes(32).toString('base64url');
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const server = createServer((req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    if (req.method !== 'GET' || !req.url?.startsWith('/callback?')) {
      res.writeHead(404).end();
      return;
    }
    const params = new URLSearchParams(req.url.slice('/callback?'.length));
    const code = params.get('code');
    if (!code || params.get('state') !== state) {
      res.writeHead(400).end('Invalid sign-in request.');
      return;
    }
    res.end('Authorization received. Return to OpenWebCLI.', () => server.emit('code', code));
  });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening', { signal });
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Could not start the sign-in callback.');
    const redirectUri = `http://127.0.0.1:${address.port}/callback`;
    const id = await client.requestSession(redirectUri, state, challenge, signal);
    const url = new URL(`${client.baseUrl}/auth/sessions/${id}`);
    url.searchParams.set('provider', provider);
    showUrl(url.toString());
    const [code] = await once(server, 'code', { signal });
    return await client.exchangeSession(id, code, redirectUri, verifier, signal);
  } catch (err) {
    if (timeout.aborted) throw new Error('Browser sign-in timed out.');
    throw err;
  } finally {
    server.close();
    server.closeAllConnections();
  }
}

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
