import readline from 'node:readline';
import { StringDecoder } from 'node:string_decoder';
import { stdin as input, stderr as output } from 'node:process';
import { OpenWebUIClient } from '../api/client.js';
import { refreshProfileSession, resolveConnection, type ConnectionOverrides } from '../config/store.js';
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

export function createClient(connection: ResolvedConnection): OpenWebUIClient {
  const { url, headers } = connection;
  if (!connection.session || !connection.token) return new OpenWebUIClient(connection);

  let refreshing: Promise<string> | undefined;
  return new OpenWebUIClient({
    ...connection,
    async accessToken(rejectedToken) {
      if (refreshing) return refreshing;
      const { token, session } = connection;
      if (token && token !== rejectedToken && session && session.expiresAt * 1000 > Date.now() + 15_000) {
        return token;
      }
      refreshing = refreshProfileSession(connection, session =>
        new OpenWebUIClient({ url, headers }).refreshSession(session.refreshToken, session.requestId),
      ).then(credentials => {
        Object.assign(connection, credentials);
        return credentials.token;
      }).finally(() => { refreshing = undefined; });
      return refreshing;
    },
  });
}

export async function createClientFromOptions(
  opts: GlobalCliOptions = {},
  requireAuth = true,
): Promise<{ client: OpenWebUIClient; connection: ResolvedConnection }> {
  const connection = await requireConnection(opts, requireAuth);
  return { client: createClient(connection), connection };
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
    const rl = readline.createInterface({ input, output });
    return new Promise((resolve) => {
      rl.question(`${question}: `, (answer) => {
        rl.close();
        resolve(answer);
      });
    });
  }

  return new Promise((resolve) => {
    output.write(`${question}: `);
    let value = '';
    const decoder = new StringDecoder('utf8');
    const wasRaw = input.isRaw;
    input.setRawMode(true);
    input.resume();

    const onData = (chunk: Buffer | string) => {
      const str = typeof chunk === 'string' ? chunk : decoder.write(chunk);
      for (const ch of str) {
        if (ch === '\r' || ch === '\n') {
          input.setRawMode(Boolean(wasRaw));
          input.pause();
          input.removeListener('data', onData);
          output.write('\n');
          resolve(value);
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
            value = Array.from(value).slice(0, -1).join('');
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
