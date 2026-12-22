import { it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Command } from 'commander';
import { OpenWebUIClient } from '../src/api/client.js';
import { registerAuthCommand } from '../src/cli/commands/auth.js';
import { createClientFromOptions } from '../src/cli/context.js';
import { loadConfig, upsertProfile } from '../src/config/store.js';

it('redacts saved credentials from JSON profile listings and preserves preferences during login', async (t) => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'owcli-auth-'));
  const configPath = path.join(tmpDir, 'config.json');
  const previousConfigPath = process.env.OWCLI_CONFIG_PATH;
  process.env.OWCLI_CONFIG_PATH = configPath;
  let output = '';
  t.mock.method(process.stdout, 'write', (chunk: unknown) => {
    output += String(chunk);
    return true;
  });
  t.mock.method(OpenWebUIClient.prototype, 'getConfig', async () => null);
  t.mock.method(OpenWebUIClient.prototype, 'getSessionUser', async () => ({
    id: 'user', role: 'user', name: 'User', email: 'user@example.com',
  }));
  try {
    await upsertProfile('work', {
      url: 'https://work.example', token: 'private-token', headers: { 'X-Auth': 'private-header' },
      session: { id: 'session', expiresAt: 100, refreshToken: 'private-refresh', requestId: crypto.randomUUID() },
      defaultModel: 'saved-model', defaultSystemPrompt: 'Saved system prompt',
    });
    const listProgram = new Command();
    registerAuthCommand(listProgram);
    await listProgram.parseAsync(['node', 'owcli', 'auth', 'profiles', '--json']);
    const listed = JSON.parse(output);
    assert.equal(listed.profiles.work.token, '[REDACTED]');
    assert.equal(listed.profiles.work.headers['X-Auth'], '[REDACTED]');
    assert.equal(listed.profiles.work.defaultModel, 'saved-model');
    assert.equal(output.includes('private-token'), false);
    assert.equal(output.includes('private-refresh'), false);
    assert.equal(output.includes('private-header'), false);

    const loginProgram = new Command().option('--url <url>').option('--profile <name>');
    registerAuthCommand(loginProgram);
    await loginProgram.parseAsync([
      'node', 'owcli', '--url', 'https://work.example', '--profile', 'work',
      'auth', 'login', '--api-key', 'new-token',
    ]);
    const profile = (await loadConfig()).profiles.work;
    assert.equal(profile?.token, 'new-token');
    assert.equal(profile?.session, undefined);
    assert.equal(profile?.headers, undefined);
    assert.equal(profile?.defaultModel, 'saved-model');
    assert.equal(profile?.defaultSystemPrompt, 'Saved system prompt');
  } finally {
    if (previousConfigPath === undefined) delete process.env.OWCLI_CONFIG_PATH;
    else process.env.OWCLI_CONFIG_PATH = previousConfigPath;
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

it('renews an expired profile once across concurrent clients and saves the rotated credentials', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'owcli-auth-'));
  const previous = process.env.OWCLI_CONFIG_PATH;
  process.env.OWCLI_CONFIG_PATH = path.join(dir, 'config.json');
  t.after(async () => {
    if (previous === undefined) delete process.env.OWCLI_CONFIG_PATH;
    else process.env.OWCLI_CONFIG_PATH = previous;
    await fs.rm(dir, { recursive: true, force: true });
  });
  const requestId = crypto.randomUUID();
  let rotations = 0;
  const server = createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/api/v1/auths/sessions/refresh') {
      rotations++;
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString());
      if (!req.headers['sec-fetch-mode'] && !req.headers.authorization &&
          body.refresh_token === 'first' && body.request_id === requestId && rotations === 1) {
        res.end(JSON.stringify({
          session_id: 'session', token: 'fresh', refresh_token: 'second', expires_at: Date.now() / 1000 + 900,
        }));
        return;
      }
    } else if (req.url === '/api/v1/auths/' && req.headers.authorization === 'Bearer fresh') {
      res.end(JSON.stringify({ id: 'user' }));
      return;
    }
    res.writeHead(401).end('{"detail":"Invalid token"}');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.close(); });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  await upsertProfile('work', {
    url: `http://127.0.0.1:${address.port}`, token: 'expired', authType: 'oidc',
    session: { id: 'session', expiresAt: 100, refreshToken: 'first', requestId },
  });
  const a = await createClientFromOptions();
  const b = await createClientFromOptions();
  const users = await Promise.all([a.client.getSessionUser(), a.client.getSessionUser(), b.client.getSessionUser()]);
  assert.deepEqual(users.map(user => user.id), ['user', 'user', 'user']);
  assert.equal(rotations, 1);
  const profile = (await loadConfig()).profiles.work!;
  assert.equal(profile.session?.refreshToken, 'second');
  assert.notEqual(profile.session?.requestId, requestId);
  const restarted = await createClientFromOptions();
  assert.equal((await restarted.client.getSessionUser()).id, 'user');
});
