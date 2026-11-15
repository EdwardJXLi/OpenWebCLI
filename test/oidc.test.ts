import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildOAuthLoginUrl, extractTokenFromInput } from '../src/cli/oidc.js';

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
});
