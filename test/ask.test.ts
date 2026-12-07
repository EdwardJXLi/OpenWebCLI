import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

async function runAsk(
  args: string[],
  handler: (method: string, url: string, body: Record<string, any>) =>
    { status?: number; value: unknown } | { sse: string } | undefined,
  temporary = true,
) {
  const server = createServer(async (request: IncomingMessage, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const rawBody = Buffer.concat(chunks).toString();
    let body = {};
    try { body = rawBody ? JSON.parse(rawBody) : {}; } catch { /* Multipart uploads are opaque to these tests. */ }
    const url = request.url ?? '/';
    const defaults: Record<string, unknown> = {
      '/api/models': { data: [{ id: 'model', name: 'Model' }] },
      '/api/v1/users/user/settings': { ui: { params: { temperature: 0.9, max_tokens: 15 } } },
      '/api/config': { features: { enable_memories: false } },
      '/api/v1/auths/': { id: 'user', role: 'user', permissions: { chat: { temporary } } },
      '/api/v1/tools/': [],
    };
    const result = handler(request.method ?? 'GET', url, body) ?? { value: defaults[url] ?? {} };
    if ('sse' in result) {
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.end(result.sse);
      return;
    }
    response.writeHead(result.status ?? 200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(result.value));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  try {
    const child = spawn(process.execPath, [
      '--import', 'tsx', 'src/index.tsx', 'ask', 'hello', ...args,
      '--url', `http://127.0.0.1:${address.port}`, '--token', 'test-token',
    ], {
      cwd: process.cwd(),
      env: { ...process.env, OWCLI_CONFIG_PATH: path.join(tmpdir(), `owcli-missing-${process.pid}.json`), NO_COLOR: '1' },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    child.stdin.end();
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once('error', reject);
      child.once('close', resolve);
    });
    return { code, stdout, stderr };
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

describe('ask command', () => {
  it('does not save a chat when account permissions cannot be loaded', async () => {
    let created = false;
    const result = await runAsk(['--save', '--json'], (_method, url) => {
      if (url === '/api/v1/auths/') return { status: 503, value: { detail: 'Permissions unavailable' } };
      if (url === '/api/v1/chats/new') created = true;
    });
    assert.equal(result.code, 1);
    assert.match(result.stderr, /Permissions unavailable/);
    assert.equal(created, false);
    assert.equal(result.stdout, '');
  });

  it('honors inherited model and temporary options', async () => {
    let completion: Record<string, any> | undefined;
    const result = await runAsk(['--model', 'explicit', '--temporary', '--json'], (_method, url, body) => {
      if (url === '/api/chat/completions') {
        completion = body;
        return { value: { choices: [{ message: { content: 'Temporary answer' } }] } };
      }
    });
    assert.equal(result.code, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).content, 'Temporary answer');
    assert.equal(completion?.model, 'explicit');
    assert.equal(completion?.id, undefined);
    assert.equal(completion?.chat_id, undefined);
  });

  it('forwards typed model parameter overrides and retains account defaults', async () => {
    let completion: Record<string, any> | undefined;
    const params = {
      top_p: 0.8,
      seed: 0,
      think: false,
      reasoning_effort: 'high',
      stop: ['END', '\n'],
      stream_response: false,
      custom_params: { thinking: { type: 'enabled', budget_tokens: 4096 } },
    };
    const result = await runAsk(['--temporary', '--params', JSON.stringify(params), '--json'], (_method, url, body) => {
      if (url === '/api/chat/completions') {
        completion = body;
        return { value: { choices: [{ message: { content: 'Configured answer' } }] } };
      }
    });
    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(completion?.params, { temperature: 0.9, max_tokens: 15, ...params });
  });

  it('continues saved chats with stored sampling parameters and RAG attachments', async () => {
    let completion: Record<string, any> | undefined;
    const existing = {
      id: 'saved', title: 'Saved', models: ['model'],
      params: { temperature: 0.2, top_p: 0.7, seed: 42, reasoning_effort: 'low', think: true },
      files: [
        { type: 'collection', id: 'knowledge' },
        { type: 'file', id: 'unlinked-pdf', name: 'unlinked.pdf' },
        { type: 'file', id: 'uploaded-image', name: 'screenshot.png' },
      ],
      history: {
        currentId: 'old-assistant',
        messages: {
          'old-user': { id: 'old-user', parentId: null, childrenIds: ['old-assistant'], role: 'user', content: 'old', timestamp: 1, files: [
            { type: 'file', id: 'document' },
            { type: 'image', id: 'pasted-image', url: 'data:image/png;base64,example' },
          ] },
          'old-assistant': { id: 'old-assistant', parentId: 'old-user', childrenIds: [], role: 'assistant', content: 'previous', timestamp: 2, done: true },
        },
      },
    };
    const result = await runAsk([
      '--chat', 'saved',
      '--params', JSON.stringify({ temperature: 0.5, top_p: 0.8, max_tokens: 12, reasoning_effort: 'medium', think: 'low' }),
      '--temperature', '0.3', '--max-tokens', '7', '--reasoning-effort', 'xhigh', '--think', 'high', '--json',
    ], (method, url, body) => {
      if (url === '/api/chat/completions') { completion = body; return { value: { status: true } }; }
      if (url.startsWith('/api/tasks/')) return { value: { task_ids: [] } };
      if (method === 'GET' && url === '/api/v1/chats/saved') return { value: {
        id: 'saved', chat: completion ? { ...existing, history: {
          currentId: completion.id,
          messages: { ...existing.history.messages, [completion.id]: { id: completion.id, role: 'assistant', childrenIds: [], content: 'continued', timestamp: 3, done: true } },
        } } : existing,
      } };
    });
    assert.equal(result.code, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).content, 'continued', JSON.stringify({ result, completion }));
    assert.deepEqual(completion?.params, {
      temperature: 0.3, top_p: 0.8, seed: 42, reasoning_effort: 'xhigh', think: 'high', max_tokens: 7,
    });
    assert.deepEqual(completion?.files.map((file: { id: string }) => file.id), ['knowledge', 'document']);
  });

  for (const [option, value] of [
    ['--params', '{invalid'],
    ['--params', 'null'],
    ['--params', '[]'],
    ['--params', '42'],
    ['--think', 'enabled'],
  ] as const) {
    it(`rejects invalid ${option} value ${JSON.stringify(value)} before requesting completion`, async () => {
      let completionCalled = false;
      const result = await runAsk([option, value, '--json'], (_method, url) => {
        if (url === '/api/chat/completions') completionCalled = true;
      });
      assert.equal(result.code, 1);
      assert.equal(completionCalled, false);
      assert.equal(result.stdout, '');
      assert.match(result.stderr, option === '--think' ? /Expected true, false/ : /JSON/);
    });
  }

  for (const [value, expected] of [['true', true], ['false', false], ['max', 'max']] as const) {
    it(`forwards --think ${value} with its correct type`, async () => {
      let completion: Record<string, any> | undefined;
      const result = await runAsk(['--temporary', '--think', value, '--json'], (_method, url, body) => {
        if (url === '/api/chat/completions') {
          completion = body;
          return { value: { choices: [{ message: { content: 'Answer' } }] } };
        }
      });
      assert.equal(result.code, 0, result.stderr);
      assert.equal(completion?.params.think, expected);
    });
  }

  it('fails on persisted provider errors without emitting a successful JSON result', async () => {
    let completion: Record<string, any> = {};
    const result = await runAsk(['--save', '--json'], (_method, url, body) => {
      if (url === '/api/v1/chats/new') return { value: { id: 'saved' } };
      if (url === '/api/chat/completions') { completion = body; return { value: { status: true } }; }
      if (url.startsWith('/api/tasks/')) return { value: { task_ids: [] } };
      if (url === '/api/v1/chats/saved') return { value: { id: 'saved', chat: { history: { messages: {
        [completion.id]: { id: completion.id, content: '', done: true, error: { content: 'Provider failed' } },
      } } } } };
    });
    assert.equal(result.code, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /Provider failed/);
  });

  it('keeps already streamed text and fails when a response ends early', async () => {
    const result = await runAsk([], (_method, url) => {
      if (url === '/api/chat/completions') return { sse: 'data: {"choices":[{"delta":{"content":"Partial"}}]}\n\n' };
    });
    assert.equal(result.code, 1);
    assert.equal(result.stdout, 'Partial');
    assert.match(result.stderr, /Response stream ended before completion/);
  });

  it('does not mark an interrupted saved response complete or emit a JSON result', async () => {
    let updatedChat = false;
    const result = await runAsk(['--save', '--json'], (method, url) => {
      if (url === '/api/v1/chats/new') return { value: { id: 'saved' } };
      if (url === '/api/chat/completions') return { sse: 'data: {"choices":[{"delta":{"content":"Partial"}}]}\n\n' };
      if (method === 'POST' && url === '/api/v1/chats/saved') updatedChat = true;
    });
    assert.equal(result.code, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /Response stream ended before completion/);
    assert.equal(updatedChat, false);
  });

  it('deletes transient persisted chats when completion fails', async () => {
    const actions: string[] = [];
    const result = await runAsk(['--web-search', '--json'], (method, url) => {
      actions.push(`${method} ${url}`);
      if (url === '/api/v1/chats/new') return { value: { id: 'transient' } };
      if (url === '/api/chat/completions') return { status: 500, value: { detail: 'Completion failed' } };
      if (method === 'DELETE') return { value: true };
    }, false);
    assert.equal(result.code, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /Completion failed/);
    assert.ok(actions.includes('DELETE /api/v1/chats/transient'));
  });

  it('reports failed local uploads instead of treating their paths as server file IDs', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'owcli-upload-'));
    const filePath = path.join(directory, 'document.txt');
    await writeFile(filePath, 'document');
    let completionCalled = false;
    try {
      const result = await runAsk(['--file', filePath, '--json'], (_method, url) => {
        if (url.startsWith('/api/v1/files/')) return { status: 500, value: { detail: 'Upload failed' } };
        if (url === '/api/chat/completions') completionCalled = true;
      });
      assert.equal(result.code, 1);
      assert.match(result.stderr, /Upload failed/);
      assert.equal(completionCalled, false);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('gives an actionable error for tool questions when stdin is piped', async () => {
    let completion: Record<string, any> = {};
    const result = await runAsk(['--save', '--json'], (_method, url, body) => {
      if (url === '/api/v1/chats/new') return { value: { id: 'saved' } };
      if (url === '/api/chat/completions') { completion = body; return { value: { status: true } }; }
      if (url.startsWith('/api/tasks/')) return { value: { task_ids: [] } };
      if (url === '/api/v1/chats/saved') return { value: { id: 'saved', chat: { history: { messages: {
        [completion.id]: { id: completion.id, content: '', done: false, output: [{ type: 'function_call', name: 'ask_user', call_id: 'question', status: 'pending', arguments: '{"questions":[{"id":"destination","question":"Where?"}]}' }] },
      } } } } };
    });
    assert.equal(result.code, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /requires an answer.*Run the command in a terminal/);
  });
});
