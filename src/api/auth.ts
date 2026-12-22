import http from 'node:http';
import https from 'node:https';
import { Readable } from 'node:stream';
import { z } from 'zod';
import type { Session } from '../config/types.js';

// fetch adds Sec-Fetch-Mode, which Open WebUI treats as a browser requesting cookies.
export async function postAuth(url: string, init: RequestInit): Promise<Response> {
  const transport = new URL(url).protocol === 'https:' ? https : http;
  const timeout = AbortSignal.timeout(15_000);
  const response = await new Promise<http.IncomingMessage>((resolve, reject) => {
    const request = transport.request(url, {
      method: 'POST',
      headers: Object.fromEntries(new Headers(init.headers)),
      signal: init.signal ? AbortSignal.any([init.signal, timeout]) : timeout,
    }, resolve);
    request.on('error', reject);
    request.end(init.body);
  });
  const status = response.statusCode!;
  const body = status === 204 ? null : Readable.toWeb(response) as ReadableStream;
  const headers = new Headers();
  for (let i = 0; i < response.rawHeaders.length; i += 2) {
    headers.append(response.rawHeaders[i]!, response.rawHeaders[i + 1]!);
  }
  return new Response(body, { status, statusText: response.statusMessage, headers });
}

const SessionResponse = z.object({
  session_id: z.string().min(1),
  token: z.string().min(1),
  expires_at: z.number().positive(),
  refresh_token: z.string().min(1),
});

export function sessionCredentials(response: unknown): { token: string; session: Session } {
  const parsed = SessionResponse.safeParse(response);
  if (!parsed.success) throw new Error('Invalid OpenWebUI session response.');
  const { token, session_id, expires_at, refresh_token } = parsed.data;
  return {
    token,
    session: {
      id: session_id,
      expiresAt: expires_at,
      refreshToken: refresh_token,
      // Reuse this ID if the server rotates the token but the response is lost.
      requestId: crypto.randomUUID(),
    },
  };
}
