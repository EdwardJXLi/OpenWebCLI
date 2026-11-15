import readline from 'node:readline';
import { stdin as input, stderr as output } from 'node:process';
import { OpenWebUIClient } from '../api/client.js';
import { resolveConnection, type ConnectionOverrides } from '../config/store.js';
import type { ResolvedConnection } from '../config/types.js';

export interface GlobalCliOptions {
  profile?: string;
  url?: string;
  token?: string;
}

export async function requireConnection(
  opts: GlobalCliOptions = {},
  requireAuth = true,
): Promise<ResolvedConnection> {
  const overrides: ConnectionOverrides = {
    profile: opts.profile,
    url: opts.url,
    token: opts.token,
  };
  const conn = await resolveConnection(overrides);
  if (!conn) {
    throw new Error(
      'No OpenWebUI server configured. Run `owcli auth login` or set OPENWEBUI_URL.',
    );
  }
  if (requireAuth && !conn.token && Object.keys(conn.headers).length === 0) {
    throw new Error(
      `No credentials configured for ${conn.url}. Run \`owcli auth login\` or set OPENWEBUI_API_KEY.`,
    );
  }
  return conn;
}

export async function createClientFromOptions(
  opts: GlobalCliOptions = {},
  requireAuth = true,
): Promise<{ client: OpenWebUIClient; connection: ResolvedConnection }> {
  const connection = await requireConnection(opts, requireAuth);
  const client = new OpenWebUIClient({
    url: connection.url,
    token: connection.token,
    headers: connection.headers,
  });
  return { client, connection };
}

export async function promptLine(
  question: string,
  defaultValue?: string,
): Promise<string> {
  const rl = readline.createInterface({ input, output });
  const suffix = defaultValue ? ` [${defaultValue}]` : '';
  return new Promise((resolve) => {
    rl.question(`${question}${suffix}: `, (answer) => {
      rl.close();
      const trimmed = answer.trim();
      resolve(trimmed || defaultValue || '');
    });
  });
}

export async function promptSecret(question: string): Promise<string> {
  if (!input.isTTY) {
    return promptLine(question);
  }

  return new Promise((resolve) => {
    output.write(`${question}: `);
    let value = '';
    const wasRaw = input.isRaw;
    input.setRawMode(true);
    input.resume();

    const onData = (chunk: Buffer) => {
      const str = chunk.toString('utf8');
      for (const ch of str) {
        if (ch === '\r' || ch === '\n') {
          input.setRawMode(Boolean(wasRaw));
          input.pause();
          input.removeListener('data', onData);
          output.write('\n');
          resolve(value.trim());
          return;
        }
        if (ch === '\u0003') {
          input.setRawMode(Boolean(wasRaw));
          input.pause();
          input.removeListener('data', onData);
          output.write('\n');
          process.exit(130);
        }
        if (ch === '\u007f' || ch === '\b') {
          if (value.length > 0) {
            value = value.slice(0, -1);
          }
        } else {
          value += ch;
        }
      }
    };

    input.on('data', onData);
  });
}

export async function readStdinIfPiped(): Promise<string> {
  if (input.isTTY) {
    return '';
  }
  const chunks: Buffer[] = [];
  for await (const chunk of input) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8').trim();
}
