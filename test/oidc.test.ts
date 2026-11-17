import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { buildOAuthLoginUrl, extractTokenFromInput, openExternalUrl } from '../src/cli/oidc.js';

describe('OIDC auth helpers', () => {
  it('builds OpenWebUI OAuth login URLs', () => {
    assert.equal(
      buildOAuthLoginUrl('https://chat.example.com/', 'oidc'),
      'https://chat.example.com/oauth/oidc/login',
    );
  });

  it('extracts tokens from raw JWT, Bearer prefix, or Cookie snippets', () => {
    assert.equal(extractTokenFromInput('  sk-abc123  '), 'sk-abc123');
    assert.equal(extractTokenFromInput('Bearer eyJhbGciOi.payload.sig'), 'eyJhbGciOi.payload.sig');
    assert.equal(
      extractTokenFromInput('oauth_session_id=foo; token=eyJhbGci.123.xyz; other=1'),
      'eyJhbGci.123.xyz',
    );
  });

  it('reports missing browser launchers without an unhandled process error', { skip: process.platform === 'win32' }, async () => {
    const previousPath = process.env.PATH;
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'owcli-browser-'));
    process.env.PATH = tmpDir;
    try {
      assert.equal(await openExternalUrl('https://example.invalid'), false);
      const launcher = process.platform === 'darwin' ? 'open' : 'xdg-open';
      await fs.writeFile(path.join(tmpDir, launcher), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
      assert.equal(await openExternalUrl('https://example.invalid'), true);
    } finally {
      if (previousPath === undefined) delete process.env.PATH;
      else process.env.PATH = previousPath;
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
