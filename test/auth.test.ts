import { it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Command } from 'commander';
import { OpenWebUIClient } from '../src/api/client.js';
import { registerAuthCommand } from '../src/cli/commands/auth.js';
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
    assert.equal(output.includes('private-header'), false);

    const loginProgram = new Command().option('--url <url>').option('--profile <name>');
    registerAuthCommand(loginProgram);
    await loginProgram.parseAsync([
      'node', 'owcli', '--url', 'https://work.example', '--profile', 'work',
      'auth', 'login', '--api-key', 'new-token',
    ]);
    const profile = (await loadConfig()).profiles.work;
    assert.equal(profile?.token, 'new-token');
    assert.equal(profile?.headers, undefined);
    assert.equal(profile?.defaultModel, 'saved-model');
    assert.equal(profile?.defaultSystemPrompt, 'Saved system prompt');
  } finally {
    if (previousConfigPath === undefined) delete process.env.OWCLI_CONFIG_PATH;
    else process.env.OWCLI_CONFIG_PATH = previousConfigPath;
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
