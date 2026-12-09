import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type RequestListener } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { it, type TestContext } from 'node:test';
import type { McpToolCategory } from '../src/config/types.js';

function launchMcp(configPath: string) {
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/index.tsx', 'mcp', '--profile', 'work'], {
    env: { OWCLI_CONFIG_PATH: configPath, NO_COLOR: '1' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const exited = once(child, 'close');
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
  let requestId = 0;

  async function exchange(method: string, params: Record<string, unknown> = {}) {
    const id = ++requestId;
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    const reply = await lines.next();
    assert.equal(reply.done, false, stderr);
    const message = JSON.parse(reply.value);
    assert.equal(message.id, id);
    return message;
  }

  async function request(method: string, params: Record<string, unknown> = {}) {
    const message = await exchange(method, params);
    assert.equal(message.error, undefined, JSON.stringify(message.error));
    return message.result;
  }

  async function initialize() {
    const init = await request('initialize', {
      protocolVersion: '2025-11-25',
      clientInfo: { name: 'test-agent', version: '1.0.0' },
      capabilities: {},
    });
    assert.equal(init.serverInfo.name, 'owcli');
    child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
    return init.capabilities;
  }

  function call(name: string, args: Record<string, unknown> = {}) {
    return request('tools/call', { name, arguments: args });
  }

  async function close() {
    child.stdin.end();
    assert.deepEqual(await exited, [0, null], stderr);
    assert.equal(stderr, '');
  }

  return { child, exchange, request, initialize, call, close };
}

async function launchCategory(t: TestContext, category: McpToolCategory, handler: RequestListener) {
  const server = createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const dir = await mkdtemp(path.join(tmpdir(), `owcli-mcp-${category}-`));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const configPath = path.join(dir, 'config.json');
  await writeFile(configPath, JSON.stringify({
    profiles: { work: { url: `http://127.0.0.1:${address.port}`, token: 'test-token' } },
    mcp: { knowledge: false, [category]: true },
  }));
  const mcp = launchMcp(configPath);
  t.after(() => { mcp.child.kill(); });
  await mcp.initialize();
  return mcp;
}

it('serves authenticated knowledge discovery, retrieval, and reading over MCP stdio', { timeout: 15_000 }, async () => {
  const firstPage = Array.from({ length: 30 }, (_, index) => ({ id: `kb-${index}`, name: `Base ${index}` }));
  const handbook = { id: 'handbook', name: 'Handbook' };
  const file = {
    id: 'policy', filename: 'Access Policy.pdf', meta: { content_type: 'application/pdf' },
    created_at: 1_700_000_000, updated_at: 1_700_000_001,
  };
  const fileText = 'A🌍 access policy.\nAccess request 42.\nAccess request 71.\nDone.';
  const firstFilePage = Array.from({ length: 30 }, (_, index) => ({
    id: `policy-${index}`,
    filename: `Access Policy ${index}.pdf`,
    collection: handbook,
    updated_at: file.updated_at,
  }));
  const requests: { method?: string; url?: string; auth?: string; body?: unknown }[] = [];
  let legacy = false;
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    requests.push({
      method: request.method,
      url: request.url,
      auth: request.headers.authorization,
      body: chunks.length > 0 ? JSON.parse(Buffer.concat(chunks).toString()) : undefined,
    });
    const url = new URL(request.url!, 'http://localhost');
    let data: unknown;
    switch (url.pathname) {
      case '/api/v1/knowledge/':
        data = legacy ? [handbook] : {
          items: url.searchParams.get('page') === '1' ? firstPage : [handbook],
          total: 31,
        };
        break;
      case '/api/v1/knowledge/search/files':
        data = {
          items: url.searchParams.get('page') === '1'
            ? (url.searchParams.has('query') ? firstFilePage : Array(30).fill({ ...file, collection: handbook }))
            : [{ ...file, collection: handbook }],
          total: 31,
        };
        break;
      case '/api/v1/knowledge/handbook/files':
        if (legacy) {
          response.writeHead(200, { 'Content-Type': 'text/html' });
          response.end('<!doctype html><html></html>');
          return;
        }
        data = { items: [file], total: 1 };
        break;
      case '/api/v1/knowledge/handbook':
        data = { ...handbook, files: [file, { id: 'notes', filename: 'Notes.txt' }] };
        break;
      case '/api/v1/retrieval/query/collection':
        data = {
          documents: [['Request access from IT.']],
          metadatas: [[{ file_id: 'policy', name: file.filename, unrelated: 'internal value' }]],
          distances: [[0.2]],
        };
        break;
      case '/api/v1/files/policy':
        data = { ...file, data: { content: fileText } };
        break;
      default:
        response.statusCode = 404;
        data = { detail: 'File not found' };
    }
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify(data));
  });

  const configDir = await mkdtemp(path.join(tmpdir(), 'owcli-mcp-'));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const configPath = path.join(configDir, 'config.json');
  await writeFile(configPath, JSON.stringify({
    activeProfile: 'default',
    profiles: { work: { url: `http://127.0.0.1:${address.port}`, token: 'test-token' } },
  }));
  const { child, initialize, request, call, close } = launchMcp(configPath);

  try {
    await initialize();
    const { tools } = await request('tools/list');
    assert.equal(tools.some(({ name }: { name: string }) => name === 'search_chats'), false);
    for (const name of [
      'list_knowledge_bases', 'list_knowledge_files', 'query_knowledge_files',
      'search_knowledge_files', 'grep_knowledge_files', 'view_file',
    ]) {
      assert.equal(tools.find((tool: { name: string }) => tool.name === name)?.annotations?.readOnlyHint, true);
    }

    const baseList = await call('list_knowledge_bases');
    assert.equal(baseList.structuredContent.next_page, 2);
    assert.deepEqual((await call('list_knowledge_bases', { page: 2 })).structuredContent, {
      knowledge_bases: [handbook], total: 31,
    });

    const fileArgs = { knowledge_id: 'handbook', query: 'access policy' };
    const fileList = await call('list_knowledge_files', fileArgs);
    const filePage = { files: [{ id: 'policy', filename: file.filename, content_type: 'application/pdf' }], total: 1 };
    assert.deepEqual(fileList.structuredContent, filePage);
    assert.ok(requests.some(({ url }) => url === '/api/v1/knowledge/handbook/files?page=1&query=access+policy'));

    const search = await call('search_knowledge_files', { query: fileArgs.query, skip: 29, count: 2 });
    const matches = [
      { id: 'policy-29', filename: 'Access Policy 29.pdf' },
      { id: file.id, filename: file.filename },
    ].map((match) => ({
      ...match,
      updated_at: file.updated_at,
      knowledge_id: handbook.id,
      knowledge_name: handbook.name,
    }));
    assert.deepEqual(search.structuredContent, { files: matches });
    assert.deepEqual(JSON.parse(search.content[0].text), matches);
    assert.deepEqual(requests.slice(-2).map(({ url }) => url), [
      '/api/v1/knowledge/search/files?page=1&query=access+policy',
      '/api/v1/knowledge/search/files?page=2&query=access+policy',
    ]);

    const scoped = await call('search_knowledge_files', fileArgs);
    assert.deepEqual(JSON.parse(scoped.content[0].text), [{
      id: file.id, filename: file.filename, updated_at: file.updated_at,
    }]);
    assert.equal(requests.at(-1)?.url, '/api/v1/knowledge/handbook/files?page=1&query=access+policy');

    const query = { knowledge_ids: ['handbook'], query: 'How do I request access?', count: 1 };
    const result = await call('query_knowledge_files', query);
    assert.deepEqual(result.structuredContent, {
      matches: [{
        content: 'Request access from IT.',
        file_id: 'policy',
        filename: file.filename,
        source: file.filename,
        distance: 0.2,
      }],
    });
    assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
    assert.deepEqual(requests.at(-1)?.body, { collection_names: ['handbook'], query: query.query, k: 1 });
    assert.equal(requests.at(-1)?.method, 'POST');
    await call('query_knowledge_files', { query: query.query });
    assert.deepEqual(requests.at(-1)?.body, {
      collection_names: [...firstPage.map(({ id }) => id), handbook.id], query: query.query, k: 5,
    });
    const denied = await call('query_knowledge_files', { ...query, knowledge_ids: ['missing'] });
    assert.equal(denied.isError, true);
    assert.equal(requests.filter(({ method }) => method === 'POST').length, 2);

    const fileInfo = {
      id: file.id, filename: file.filename, updated_at: file.updated_at, created_at: file.created_at,
    };
    const first = await call('view_file', { file_id: file.id, max_chars: 2 });
    assert.deepEqual(first.structuredContent, {
      ...fileInfo, content: 'A🌍', truncated: true,
      offset: 0, total_chars: Array.from(fileText).length, returned_chars: 2, next_offset: 2,
    });
    const rest = await call('view_file', { file_id: file.id, offset: first.structuredContent.next_offset });
    assert.equal(rest.structuredContent.content, ' access policy.\nAccess request 42.\nAccess request 71.\nDone.');
    assert.equal(rest.structuredContent.truncated, false);
    const lines = await call('view_file', {
      file_id: file.id, start_line: 2, end_line: 3, offset: 1, max_chars: 2,
    });
    assert.deepEqual(lines.structuredContent, {
      ...fileInfo, content: '2: Access request 42.\n3: Access request 71.',
      total_lines: 4, showing_lines: '2-3', truncated: true, next_start_line: 4,
    });
    const numbered = await call('view_file', {
      file_id: file.id, offset: Array.from('A🌍 access policy.\n').length, max_chars: 6, line_numbers: true,
    });
    assert.equal(numbered.structuredContent.content, '2: Access');
    const missing = await call('view_file', { file_id: 'missing' });
    assert.equal(missing.isError, true);

    const pattern = 'access request \\d+';
    const grep = await call('grep_knowledge_files', { file_id: file.id, pattern, case_insensitive: true });
    assert.equal(grep.content[0].text, [
      `${file.id}  ${file.filename}:2: Access request 42.`,
      `${file.id}  ${file.filename}:3: Access request 71.`,
    ].join('\n'));
    const beforeGrep = requests.length;
    const count = await call('grep_knowledge_files', { pattern, case_insensitive: true, count_only: true });
    assert.equal(count.content[0].text, `${file.id}  ${file.filename}: 2\n[2 total matches]`);
    const grepUrls = requests.slice(beforeGrep).map(({ url }) => url);
    assert.ok(grepUrls.includes('/api/v1/knowledge/search/files?page=2'));
    assert.equal(grepUrls.filter((url) => url === '/api/v1/files/policy').length, 1);

    legacy = true;
    assert.deepEqual((await call('list_knowledge_bases')).structuredContent, {
      knowledge_bases: [handbook], total: 1,
    });
    assert.deepEqual((await call('list_knowledge_files', fileArgs)).structuredContent, filePage);
    assert.ok(requests.every(({ auth }) => auth === 'Bearer test-token'));

    await close();
  } finally {
    child.kill();
    await Promise.all([
      new Promise<void>((resolve) => server.close(() => resolve())),
      rm(configDir, { recursive: true, force: true }),
    ]);
  }
});

it('does not expose disabled MCP tools on a new connection', { timeout: 15_000 }, async (t) => {
  const configDir = await mkdtemp(path.join(tmpdir(), 'owcli-mcp-disabled-'));
  t.after(() => rm(configDir, { recursive: true, force: true }));
  const configPath = path.join(configDir, 'config.json');
  await writeFile(configPath, JSON.stringify({
    profiles: { work: { url: 'http://127.0.0.1:1', token: 'test-token' } },
    mcp: { knowledge: false },
  }));
  const mcp = launchMcp(configPath);
  t.after(() => { mcp.child.kill(); });
  assert.equal((await mcp.initialize()).tools, undefined);
  const reply = await mcp.exchange('tools/call', { name: 'list_knowledge_bases', arguments: {} });
  assert.equal(reply.error.code, -32601);
  await mcp.close();
});

it('searches and reads only the account’s chats when the Chat category is enabled', { timeout: 15_000 }, async (t) => {
  const owner = 'account';
  const chat = {
    id: 'policy',
    title: 'Access policy',
    user_id: owner,
    created_at: 50,
    updated_at: 100,
    chat: {
      history: {
        currentId: 'answer',
        messages: {
          question: {
            id: 'question', role: 'user', content: 'Who approves access?',
            parentId: null, childrenIds: ['sibling', 'answer'],
          },
          sibling: {
            id: 'sibling', role: 'assistant', content: 'Discarded answer',
            parentId: 'question', childrenIds: [],
          },
          answer: {
            id: 'answer', role: 'assistant', content: '🌍 IT approves access.',
            parentId: 'question', childrenIds: [],
          },
        },
      },
    },
  };
  const requests: string[] = [];
  const server = createServer((request, response) => {
    const url = new URL(request.url!, 'http://localhost');
    requests.push(url.pathname + url.search);
    response.setHeader('Content-Type', 'application/json');
    if (request.headers.authorization !== 'Bearer test-token') {
      response.writeHead(401).end('{}');
      return;
    }
    switch (url.pathname) {
      case '/api/v1/chats/search':
        response.end(JSON.stringify([
          { id: 'outside', title: 'Outside date range', updated_at: 110 },
          { id: chat.id, title: chat.title, updated_at: chat.updated_at },
          { id: 'title-only', title: 'Access FAQ', updated_at: 90 },
        ]));
        break;
      case '/api/v1/chats/policy/search/snippet':
        response.end(JSON.stringify('Who approves access?'));
        break;
      case '/api/v1/chats/policy':
        response.end(JSON.stringify(chat));
        break;
      case '/api/v1/chats/shared':
        response.end(JSON.stringify({ ...chat, id: 'shared', user_id: 'another-account' }));
        break;
      case '/api/v1/auths/':
        response.end(JSON.stringify({ id: owner }));
        break;
      default:
        response.writeHead(404).end('{}');
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const configDir = await mkdtemp(path.join(tmpdir(), 'owcli-mcp-chat-'));
  t.after(() => rm(configDir, { recursive: true, force: true }));
  const configPath = path.join(configDir, 'config.json');
  await writeFile(configPath, JSON.stringify({
    profiles: { work: { url: `http://127.0.0.1:${address.port}`, token: 'test-token' } },
    mcp: { knowledge: false, chat: true },
  }));
  const mcp = launchMcp(configPath);
  t.after(() => { mcp.child.kill(); });

  await mcp.initialize();
  const { tools } = await mcp.request('tools/list');
  assert.deepEqual(tools.map(({ name }: { name: string }) => name), ['search_chats', 'view_chat']);
  const result = await mcp.call('search_chats', { query: 'access', start_timestamp: 90, end_timestamp: 100 });
  const expected = [
    { id: 'policy', title: 'Access policy', updated_at: 100, snippet: 'Who approves access?' },
    { id: 'title-only', title: 'Access FAQ', updated_at: 90, snippet: 'Title match: Access FAQ' },
  ];
  assert.deepEqual(result.structuredContent, { chats: expected });
  assert.deepEqual(JSON.parse(result.content[0].text), expected);
  assert.equal(requests[0], '/api/v1/chats/search?text=access&page=1');
  assert.deepEqual(requests.slice(1).sort(), [
    '/api/v1/chats/policy/search/snippet?text=access',
    '/api/v1/chats/title-only/search/snippet?text=access',
  ]);

  const { structuredContent: viewed } = await mcp.call('view_chat', { chat_id: chat.id });
  assert.deepEqual(viewed, {
    id: chat.id, title: chat.title, updated_at: chat.updated_at, created_at: chat.created_at,
    messages: [
      { role: 'user', content: 'Who approves access?' },
      { role: 'assistant', content: '🌍 IT approves access.' },
    ],
  });
  const firstPage = await mcp.call('view_chat', { chat_id: chat.id, max_chars: 1 });
  assert.deepEqual(firstPage.structuredContent.messages, [{ role: 'assistant', content: '🌍' }]);
  const continued = await mcp.call('view_chat', {
    chat_id: chat.id,
    offset: firstPage.structuredContent.next_offset,
    message_offset: firstPage.structuredContent.next_message_offset,
  });
  assert.deepEqual(continued.structuredContent.messages, [
    { role: 'user', content: 'Who approves access?' },
    { role: 'assistant', content: ' IT approves access.' },
  ]);
  const denied = await mcp.call('view_chat', { chat_id: 'shared' });
  assert.equal(denied.isError, true);

  await mcp.close();
});

it('searches and reads pages of accessible notes when the Notes category is enabled', { timeout: 15_000 }, async (t) => {
  const note = {
    id: 'handover',
    title: 'Handover',
    created_at: 80_000_000_000,
    updated_at: 100_000_000_000,
    data: {
      content: { md: 'Overview\n\n🌍 Release checklist' },
      pages: [
        { id: 'main', title: 'Overview', parent_id: null, content: { md: 'Overview' } },
        { id: 'release', title: 'Release', parent_id: 'main', content: { md: '🌍 Release checklist' } },
      ],
    },
  };
  const requests: string[] = [];
  const mcp = await launchCategory(t, 'notes', (request, response) => {
    const url = new URL(request.url!, 'http://localhost');
    requests.push(url.pathname + url.search);
    response.setHeader('Content-Type', 'application/json');
    if (request.headers.authorization !== 'Bearer test-token') {
      response.writeHead(401).end('{}');
      return;
    }
    if (url.pathname === '/api/v1/notes/search') {
      response.end(JSON.stringify({
        items: [
          { ...note, id: 'old', updated_at: 89_000_000_000 },
          { ...note, data: { page_id: 'release', page_title: 'Release', content: { md: '🌍 Release checklist' } } },
        ],
        total: 2,
      }));
    } else if (url.pathname === '/api/v1/notes/handover') {
      response.end(JSON.stringify(note));
    } else {
      response.writeHead(403).end(JSON.stringify({ detail: 'Access denied' }));
    }
  });
  const { tools } = await mcp.request('tools/list');
  assert.deepEqual(tools.map(({ name }: { name: string }) => name), ['search_notes', 'view_note']);
  const result = await mcp.call('search_notes', { query: 'release', start_timestamp: 90, end_timestamp: 100 });
  const matches = [{
    id: note.id,
    title: note.title,
    snippet: '🌍 Release checklist',
    page_id: 'release',
    page_title: 'Release',
    url: '/notes/handover?page=release',
    updated_at: note.updated_at,
  }];
  assert.deepEqual(result.structuredContent, { notes: matches });
  assert.deepEqual(JSON.parse(result.content[0].text), matches);
  assert.equal(requests[0], '/api/v1/notes/search?query=release&permission=read&page=1');

  const whole = await mcp.call('view_note', { note_id: note.id });
  assert.equal(whole.structuredContent.content, note.data.content.md);
  assert.deepEqual(whole.structuredContent.pages, [
    { id: 'main', title: 'Overview', parent_id: null },
    { id: 'release', title: 'Release', parent_id: 'main' },
  ]);
  const first = await mcp.call('view_note', { note_id: note.id, page_id: 'release', max_chars: 1 });
  assert.equal(first.structuredContent.content, '🌍');
  assert.equal(first.structuredContent.next_offset, 1);
  const rest = await mcp.call('view_note', { note_id: note.id, page_id: 'release', offset: 1 });
  assert.equal(rest.structuredContent.content, ' Release checklist');
  assert.equal((await mcp.call('view_note', { note_id: 'restricted' })).isError, true);
  await mcp.close();
});

it('searches and lists account memories when the Memories category is enabled', { timeout: 15_000 }, async (t) => {
  const memory = {
    id: 'units', type: 'user', path: 'preferences/units', content: 'Use metric units.',
    created_at: 81, updated_at: 90,
  };
  const other = {
    id: 'release', type: 'context', path: null, content: 'Check the release logs.',
    created_at: 91, updated_at: 100,
  };
  const withInternalFields = { ...memory, user_id: 'account', meta: { internal: true } };
  const requests: { method?: string; path?: string; body?: unknown }[] = [];
  const mcp = await launchCategory(t, 'memories', async (request, response) => {
    response.setHeader('Content-Type', 'application/json');
    if (request.headers.authorization !== 'Bearer test-token') {
      response.writeHead(401).end('{}');
      return;
    }
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    requests.push({
      method: request.method,
      path: request.url,
      body: chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined,
    });
    if (request.url === '/api/v1/memories/search') {
      response.end(JSON.stringify([withInternalFields]));
    } else if (request.url === '/api/v1/memories/') {
      response.end(JSON.stringify([withInternalFields, other]));
    } else {
      response.writeHead(404).end('{}');
    }
  });
  const { tools } = await mcp.request('tools/list');
  assert.deepEqual(tools.map(({ name }: { name: string }) => name), ['search_memories', 'list_memories']);
  const args = { query: 'metric', count: 2, type: 'user', path: 'preferences', memory_id: memory.id };
  const result = await mcp.call('search_memories', args);
  assert.deepEqual(result.structuredContent, { memories: [memory] });
  assert.deepEqual(JSON.parse(result.content[0].text), [memory]);
  assert.deepEqual(requests[0], {
    method: 'POST', path: '/api/v1/memories/search',
    body: { query: args.query, limit: args.count, type: args.type, path: args.path, memory_id: args.memory_id },
  });
  const first = await mcp.call('list_memories', { count: 1 });
  assert.deepEqual(first.structuredContent, { memories: [memory], total: 2, next_offset: 1 });
  const next = await mcp.call('list_memories', { offset: first.structuredContent.next_offset });
  assert.deepEqual(next.structuredContent, { memories: [other], total: 2 });
  assert.deepEqual(requests.slice(1), Array(2).fill({
    method: 'GET', path: '/api/v1/memories/', body: undefined,
  }));
  await mcp.close();
});
