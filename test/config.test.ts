import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  loadConfig,
  normalizeServerUrl,
  resolveConnection,
  upsertProfile,
} from '../src/config/store.js';

describe('config store', () => {
  it('normalizes server URLs', () => {
    assert.equal(normalizeServerUrl('localhost:3000/'), 'http://localhost:3000');
    assert.equal(
      normalizeServerUrl('https://chat.example.com///'),
      'https://chat.example.com',
    );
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
