import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  loadConfig,
  normalizeServerUrl,
  resolveConnection,
  upsertProfile,
  updateActiveProfileFields,
} from '../src/config/store.js';

describe('config store', () => {
  it('normalizes server URLs', () => {
    assert.equal(normalizeServerUrl('localhost:3000/'), 'http://localhost:3000');
    assert.equal(
      normalizeServerUrl('https://chat.example.com///'),
      'https://chat.example.com',
    );
  });

  it('inherits credentials only for the saved server origin', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'owcli-cfg-'));
    const configPath = path.join(tmpDir, 'config.json');
    try {
      await upsertProfile('work', {
        url: 'https://work.example/app', token: 'saved-token', headers: { 'X-Auth': 'saved-header' },
      }, { configPath });
      const sameOrigin = await resolveConnection({ configPath, url: 'https://work.example:443/other' });
      assert.equal(sameOrigin?.token, 'saved-token');
      assert.deepEqual(sameOrigin?.headers, { 'X-Auth': 'saved-header' });
      for (const url of ['https://other.example', 'http://work.example', 'https://work.example:8443']) {
        const otherOrigin = await resolveConnection({ configPath, url });
        assert.equal(otherOrigin?.token, undefined);
        assert.deepEqual(otherOrigin?.headers, {});
      }
      const explicit = await resolveConnection({ configPath, url: 'https://other.example', token: 'explicit-token' });
      assert.equal(explicit?.token, 'explicit-token');
      assert.deepEqual(explicit?.headers, {});
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('preserves login preferences on the same server while replacing authentication fields', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'owcli-cfg-'));
    const configPath = path.join(tmpDir, 'config.json');
    try {
      await upsertProfile('work', {
        url: 'https://work.example', token: 'old-token', headers: { 'X-Auth': 'old-header' },
        defaultModel: 'saved-model', defaultSystemPrompt: 'Saved system prompt',
      }, { configPath });
      const config = await upsertProfile('work', {
        url: 'https://work.example/', token: 'new-token', defaultModel: undefined,
      }, { configPath, preservePreferences: true });
      assert.deepEqual(config.profiles.work, {
        url: 'https://work.example', token: 'new-token', defaultModel: 'saved-model',
        defaultSystemPrompt: 'Saved system prompt',
      });
      const changedServer = await upsertProfile('work', {
        url: 'https://other.example', token: 'other-token',
      }, { configPath, preservePreferences: true });
      assert.equal(changedServer.profiles.work?.defaultModel, undefined);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('serializes concurrent profile transactions', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'owcli-cfg-'));
    const configPath = path.join(tmpDir, 'config.json');
    try {
      await Promise.all(Array.from({ length: 8 }, (_, i) =>
        upsertProfile(`profile-${i}`, { url: `http://server-${i}` }, { configPath })));
      assert.equal(Object.keys((await loadConfig(configPath)).profiles).length, 8);
      await Promise.all([
        updateActiveProfileFields({ defaultModel: 'model' }, { profile: 'profile-0', configPath }),
        updateActiveProfileFields({ defaultSystemPrompt: 'system' }, { profile: 'profile-0', configPath }),
      ]);
      assert.deepEqual((await loadConfig(configPath)).profiles['profile-0'], {
        url: 'http://server-0', defaultModel: 'model', defaultSystemPrompt: 'system',
      });
      assert.deepEqual(await fs.readdir(tmpDir), ['config.json']);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('serializes profile transactions across processes and recovers an abandoned lock', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'owcli-cfg-'));
    const configPath = path.join(tmpDir, 'config.json');
    const moduleUrl = new URL('../src/config/store.ts', import.meta.url).href;
    try {
      await fs.mkdir(`${configPath}.lock`);
      await fs.writeFile(path.join(`${configPath}.lock`, 'owner-2147483647'), '');
      await Promise.all(Array.from({ length: 3 }, (_, i) => promisify(execFile)(process.execPath, [
        '--import', 'tsx', '--input-type=module', '-e',
        `import {upsertProfile} from ${JSON.stringify(moduleUrl)}; await upsertProfile('process-${i}', {url:'http://server-${i}'}, {configPath:process.argv[1]});`,
        configPath,
      ])));
      assert.equal(Object.keys((await loadConfig(configPath)).profiles).length, 3);
      assert.deepEqual(await fs.readdir(tmpDir), ['config.json']);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('persists profiles with 0600 permissions and applies env overrides', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'owcli-cfg-'));
    const configPath = path.join(tmpDir, 'config.json');

    try {
      await upsertProfile(
        'work',
        {
          url: 'https://openwebui.internal/',
          token: 'saved-token',
          authType: 'api_key',
          defaultModel: 'llama3.2:latest',
        },
        { configPath, setActive: true },
      );

      const loaded = await loadConfig(configPath);
      assert.equal(loaded.activeProfile, 'work');
      assert.equal(loaded.profiles.work?.url, 'https://openwebui.internal');

      const stat = await fs.stat(configPath);
      assert.equal(stat.mode & 0o777, 0o600);

      const resolved = await resolveConnection({ configPath });
      assert.equal(resolved?.url, 'https://openwebui.internal');
      assert.equal(resolved?.token, 'saved-token');
      assert.equal(resolved?.defaultModel, 'llama3.2:latest');

      const overridden = await resolveConnection({
        configPath,
        url: 'http://localhost:8080/',
        token: 'flag-token',
      });
      assert.equal(overridden?.url, 'http://localhost:8080');
      assert.equal(overridden?.token, 'flag-token');
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
