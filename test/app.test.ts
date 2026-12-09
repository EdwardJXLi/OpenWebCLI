import { it } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { stripVTControlCharacters } from 'node:util';
import { App } from '../src/tui/App.js';
import { ApiError, OpenWebUIClient } from '../src/api/client.js';
import { appendUserAndAssistant, createEditedUserBranch, createEmptyChat, getActiveBranch } from '../src/api/chatTree.js';
import { mouseEmitter } from '../src/tui/utils/mouse.js';
import type { ChatObject, ChatResponse, SessionUser, ChatCompletionRequest } from '../src/api/types.js';
import { loadMcpSettings } from '../src/config/store.js';
import { renderTerminal } from './terminal.js';
import { clipboardPng, withClipboardHelpers, writeClipboardHelper } from './clipboard.js';

function chatRecord(id: string, chat: ChatObject = createEmptyChat({ title: `CHAT-${id}`, model: 'model' })): ChatResponse {
  return { id, user_id: 'user', title: chat.title, chat, created_at: 1, updated_at: 1 };
}

function mockClient(overrides: Partial<OpenWebUIClient> = {}) {
  const requests: ChatCompletionRequest[] = [];
  const saved = new Map<string, ChatResponse>([['A', chatRecord('A')]]);
  const client = new OpenWebUIClient({ url: 'https://example.invalid' });
  Object.assign(client, {
    getSessionUser: async () => ({ id: 'user', name: 'User', role: 'admin', email: 'user@example.com' }),
    listModels: async () => [{ id: 'model' }], getUserSettings: async () => ({}),
    getConfig: async () => ({}), listTools: async () => [], listFolders: async () => [],
    listChats: async () => [{ id: 'A', title: 'A', created_at: 1, updated_at: 1 }],
    listPinnedChats: async () => [], markChatRead: async () => {}, stopChatTasks: async () => {},
    getChat: async (id: string) => saved.get(id)!,
    uploadFile: async () => ({ id: 'file', filename: 'private.txt' }), waitForFileProcessed: async () => {},
    createChat: async (chat: ChatObject) => {
      const result = chatRecord('created', chat); saved.set(result.id, result); return result;
    },
    updateChat: async (id: string, patch: Partial<ChatObject>) => {
      const record = saved.get(id)!;
      const updated = { ...record, chat: { ...record.chat, ...patch } };
      saved.set(id, updated); return updated;
    },
    runPersistedChatCompletion: async (payload: ChatCompletionRequest) => { requests.push(payload); return { mode: 'sse' }; },
    runTemporaryChatCompletion: async (payload: ChatCompletionRequest) => { requests.push(payload); return { mode: 'sse' }; },
    ...overrides,
  });
  return { client, requests, saved };
}

async function renderApp(client: OpenWebUIClient, initialChatId?: string, columns = 100) {
  return renderTerminal(React.createElement(App, {
    client, connection: { url: client.baseUrl, profileName: 'test', defaultModel: 'model', headers: {} }, initialChatId,
  }), columns, 30);
}

async function send(terminal: Awaited<ReturnType<typeof renderApp>>, text: string) {
  await terminal.input(text);
  await terminal.input('\r');
}

async function waitForTerminal(terminal: Awaited<ReturnType<typeof renderApp>>, condition: () => boolean) {
  for (let attempt = 0; attempt < 100 && !condition(); attempt += 1) {
    await delay(10);
    await terminal.flush();
  }
  assert.ok(condition(), 'Terminal did not reach the expected state');
}

it('edits and reopens saved MCP settings from the app', async (t) => {
  const configDir = await fs.mkdtemp(path.join(os.tmpdir(), 'owcli-mcp-settings-'));
  const configPath = path.join(configDir, 'config.json');
  const previousConfigPath = process.env.OWCLI_CONFIG_PATH;
  process.env.OWCLI_CONFIG_PATH = configPath;
  t.after(async () => {
    if (previousConfigPath === undefined) delete process.env.OWCLI_CONFIG_PATH;
    else process.env.OWCLI_CONFIG_PATH = previousConfigPath;
    await fs.rm(configDir, { recursive: true, force: true });
  });

  const { client } = mockClient();
  const terminal = await renderApp(client);
  t.after(() => terminal.close());
  await waitForTerminal(terminal, () => terminal.output().includes('Ctrl+B: chats'));
  await send(terminal, '/mcp');
  await waitForTerminal(terminal, () => terminal.output().includes('[x] Knowledge'));
  assert.ok(terminal.output().includes('Allow agents to find and read knowledge files.'));
  assert.ok(terminal.output().includes('Allow agents to search and read saved chats.'));
  terminal.clearOutput();
  await terminal.input('\r');
  await waitForTerminal(terminal, () => terminal.output().includes('[ ] Knowledge'));
  assert.equal((await loadMcpSettings(configPath)).knowledge, false);

  terminal.clearOutput();
  await terminal.input('\x1b');
  await waitForTerminal(terminal, () => terminal.output().includes('Ctrl+B: chats'));
  await terminal.input('\x0b');
  await terminal.input('mcp settings');
  await terminal.input('\r');
  await waitForTerminal(terminal, () => terminal.output().includes('[ ] Knowledge'));
  assert.ok(terminal.output().includes('[ ] Chat'));
  await terminal.input('\x1b[B');
  await terminal.input('\r');
  await waitForTerminal(terminal, () => terminal.output().includes('[x] Chat'));
  assert.ok(terminal.output().includes('[ ] Notes'));
  assert.ok(terminal.output().includes('[ ] Memories'));
  assert.deepEqual(await loadMcpSettings(configPath), {
    knowledge: false, chat: true, notes: false, memories: false,
  });
});

for (const view of ['archives', 'search'] as const) {
  it(`loads older chats in ${view} on an 80-column terminal`, async () => {
    const pages: number[] = [];
    const opened: string[] = [];
    const first = Array.from({ length: 60 }, (_, index) => ({
      id: `chat-${index}`, title: `Match ${index}`, created_at: 1, updated_at: 1,
    }));
    const older = { id: 'older', title: 'Older match', created_at: 1, updated_at: 1 };
    const load = async (page = 1) => {
      pages.push(page);
      return page === 1 ? first : [first[59]!, older];
    };
    const { client } = mockClient({
      listArchivedChats: load,
      searchChats: (_query, page) => load(page),
      getChat: async (id) => {
        opened.push(id);
        return chatRecord(id);
      },
    });
    const previousColumns = process.stdout.columns;
    process.stdout.columns = 80;
    const terminal = await renderApp(client, undefined, 80);
    try {
      await waitForTerminal(terminal, () => terminal.output().includes('Ctrl+B: chats'));
      if (view === 'search') {
        await terminal.input('\x0b');
        await terminal.input('find chats');
        await terminal.input('\r');
        await waitForTerminal(terminal, () => terminal.output().includes('search...'));
        await send(terminal, 'match');
      } else {
        await terminal.input('\x02');
        await waitForTerminal(terminal, () => terminal.output().includes('3:Arch'));
        await terminal.input('\t');
        await terminal.input('3');
      }
      await waitForTerminal(terminal, () => terminal.output().includes('Match 0'));
      await terminal.input('G');
      assert.ok(terminal.output().includes('Load more'));

      terminal.clearOutput();
      await terminal.input('\r');
      await waitForTerminal(terminal, () => terminal.output().includes('Older match'));
      assert.deepEqual(pages, [1, 2]);
      const frame = stripVTControlCharacters(terminal.output()).trimEnd().split('\n').slice(-30);
      assert.equal(frame.filter((line) => line.includes('Match 59')).length, 1);
      assert.ok(!frame.some((line) => line.includes('Load more')));

      await terminal.input('\r');
      assert.deepEqual(opened, ['older']);
    } finally {
      terminal.close();
      process.stdout.columns = previousColumns;
    }
  });
}

it('keeps search results when a superseded archive page finishes loading', async () => {
  const pages: number[] = [];
  const archives = Array.from({ length: 60 }, (_, index) => ({
    id: `archived-${index}`, title: `Archived ${index}`, created_at: 1, updated_at: 1,
  }));
  const archivedPage = Promise.withResolvers<typeof archives>();
  const { client } = mockClient({
    listArchivedChats: async (page = 1) => {
      pages.push(page);
      return page === 1 ? archives : archivedPage.promise;
    },
    searchChats: async () => [{ id: 'result', title: 'Current search result', created_at: 1, updated_at: 1 }],
  });
  const terminal = await renderApp(client);
  try {
    await terminal.input('\t');
    await terminal.input('3');
    await waitForTerminal(terminal, () => terminal.output().includes('Archived 0'));
    await terminal.input('G');
    await terminal.input('\r');
    await waitForTerminal(terminal, () => pages.includes(2));
    await terminal.input('/');
    await send(terminal, 'current');
    await waitForTerminal(terminal, () => terminal.output().includes('Current search result'));

    archivedPage.resolve([{ id: 'old', title: 'Older archive', created_at: 1, updated_at: 1 }]);
    await terminal.flush();
    const frame = stripVTControlCharacters(terminal.output()).trimEnd().split('\n').slice(-30).join('\n');
    assert.match(frame, /Current search result/);
  } finally {
    archivedPage.resolve([]);
    terminal.close();
  }
});

it('opens the current chat from the shortcut, slash command, and palette while preserving the draft', { skip: process.platform === 'win32' }, async () => {
  const previousPath = process.env.PATH;
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'owcli-browser-'));
  const openedPath = path.join(directory, 'opened-url');
  const launcher = process.platform === 'darwin' ? 'open' : 'xdg-open';
  await fs.writeFile(path.join(directory, launcher), `#!${process.execPath}\nrequire('node:fs').writeFileSync(${JSON.stringify(openedPath)}, process.argv[2]);\n`, { mode: 0o700 });
  process.env.PATH = directory;
  const { client, requests, saved } = mockClient({ baseUrl: 'https://example.invalid/webui' });
  const chatId = 'chat/id?#';
  saved.set(chatId, chatRecord(chatId));
  const terminal = await renderApp(client, chatId);
  try {
    for (const action of ['shortcut', 'slash', 'palette']) {
      if (action === 'shortcut') {
        await terminal.input('Unsent draft');
        await terminal.input('\x0f');
      } else if (action === 'slash') {
        await terminal.input('/op');
        await terminal.input('\t');
        await terminal.input('\r');
      } else {
        await terminal.input('\x0b');
        await terminal.input('Open Chat in Open WebUI');
        await terminal.input('\r');
      }
      const expected = 'https://example.invalid/webui/c/chat%2Fid%3F%23';
      let opened = '';
      for (let attempt = 0; attempt < 100 && opened !== expected; attempt += 1) {
        opened = await fs.readFile(openedPath, 'utf8').catch(() => '');
        if (opened !== expected) await delay(10);
      }
      assert.equal(opened, expected);
      await fs.rm(openedPath);
      if (action === 'shortcut') {
        terminal.clearOutput();
        await terminal.input(' preserved');
        assert.ok(terminal.output().includes('Unsent draft preserved'));
        await terminal.input('\x15');
      }
    }
    assert.equal(requests.length, 0);
    assert.equal(saved.size, 2);
  } finally {
    terminal.close();
    if (previousPath === undefined) delete process.env.PATH;
    else process.env.PATH = previousPath;
    await fs.rm(directory, { recursive: true, force: true });
  }
});

it('explains why new and temporary chats cannot be opened in Open WebUI', async () => {
  const { client, requests, saved } = mockClient();
  const terminal = await renderApp(client);
  try {
    await send(terminal, '/open');
    assert.ok(terminal.output().includes('Send a message before opening this chat in Open WebUI.'));
    await send(terminal, '/temp');
    await send(terminal, 'Temporary question');
    terminal.clearOutput();
    await terminal.input('\x0f');
    assert.ok(terminal.output().includes('Temporary chats cannot be opened in Open WebUI.'));
    assert.equal(requests.length, 1);
    assert.equal(saved.size, 1);
  } finally { terminal.close(); }
});

it('shows the chat URL when no browser launcher is available', { skip: process.platform === 'win32' }, async () => {
  const previousPath = process.env.PATH;
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'owcli-browser-'));
  process.env.PATH = directory;
  const { client } = mockClient();
  const terminal = await renderApp(client, 'A');
  try {
    await send(terminal, '/open');
    await waitForTerminal(terminal, () => terminal.output().includes('Could not open browser. Open https://example.invalid/c/A'));
  } finally {
    terminal.close();
    if (previousPath === undefined) delete process.env.PATH;
    else process.env.PATH = previousPath;
    await fs.rm(directory, { recursive: true, force: true });
  }
});

it('navigates visible sources through the app keyboard focus path', async () => {
  const turn = appendUserAndAssistant(createEmptyChat(), 'Question', 'model');
  const assistant = turn.chat.history.messages[turn.assistantMessageId]!;
  assistant.content = 'Answer';
  assistant.sources = Array.from({ length: 3 }, (_, i) => ({ source: { name: `Source ${i + 1}` } }));
  const { client, saved } = mockClient();
  saved.set('A', chatRecord('A', turn.chat));
  const terminal = await renderApp(client, 'A');
  const expectSelected = async (key: string, expected: string) => {
    terminal.clearOutput();
    await terminal.input(key);
    const highlights = [...terminal.output().matchAll(/\x1b\[7m([\s\S]*?)\x1b\[(?:27|0)m/g)]
      .map((match) => stripVTControlCharacters(match[1]!)).filter((text) => text.startsWith('Source'));
    assert.deepEqual(highlights, [expected]);
  };
  try {
    await terminal.input('\x1b[Z');
    await expectSelected('s', 'Source 1');
    await expectSelected('\x1b[B', 'Source 2');
    await expectSelected('\x1b[A', 'Source 1');
    terminal.clearOutput();
    await terminal.input('s');
    assert.ok(terminal.output().includes('↑/↓:msg'));
    await terminal.input('\x1b[A');
    await terminal.input('e');
    assert.ok(terminal.output().includes('Edit: Question'));
  } finally {
    terminal.close();
  }
});

it('edits the latest user message on the active branch with Up from an empty composer', async () => {
  const first = appendUserAndAssistant(createEmptyChat(), 'First question', 'model');
  first.chat.history.messages[first.assistantMessageId]!.content = 'First answer';
  const last = appendUserAndAssistant(first.chat, 'Last question', 'model', {
    files: [{ type: 'file', id: 'attached-file' }],
  });
  const alternate = createEditedUserBranch(last.chat, last.userMessageId, 'Other branch', 'model');
  alternate.chat.history.currentId = last.assistantMessageId;
  const { client, requests, saved } = mockClient();
  saved.set('A', chatRecord('A', alternate.chat));
  const terminal = await renderApp(client, 'A');
  try {
    terminal.clearOutput();
    await terminal.input('\x1b[A');
    assert.ok(terminal.output().includes('Edit: Last question'));
    assert.equal(requests.length, 0);
    await terminal.input(' revised');
    await terminal.input('\r');
    assert.deepEqual(requests[0]?.messages, [
      { role: 'user', content: 'First question' },
      { role: 'assistant', content: 'First answer' },
      { role: 'user', content: 'Last question revised' },
    ]);
    const chat = saved.get('A')!.chat;
    const edited = getActiveBranch(chat).at(-2)!;
    assert.notEqual(edited.id, last.userMessageId);
    assert.deepEqual(edited.files, [{ type: 'file', id: 'attached-file' }]);
    assert.equal(chat.history.messages[last.userMessageId]?.content, 'Last question');
    assert.equal(chat.history.messages[alternate.userMessageId]?.content, 'Other branch');
  } finally { terminal.close(); }
});

it('preserves a composer draft and allows cancelling an edit opened with Up', async () => {
  const turn = appendUserAndAssistant(createEmptyChat(), 'Original question', 'model');
  const { client, requests, saved } = mockClient();
  saved.set('A', chatRecord('A', turn.chat));
  const terminal = await renderApp(client, 'A');
  try {
    await terminal.input('Unsent draft');
    terminal.clearOutput();
    await terminal.input('\x1b[A');
    await terminal.input(' continued');
    assert.ok(terminal.output().includes('Unsent draft continued'));
    assert.ok(!terminal.output().includes('Edit:'));
    await terminal.input('\x15');
    await terminal.input('\x1b[A');
    assert.ok(terminal.output().includes('Edit: Original question'));
    await terminal.input(' changed');
    terminal.clearOutput();
    await terminal.input('\x1b');
    assert.ok(!terminal.output().includes('Edit:'));
    assert.equal(requests.length, 0);
    assert.equal(saved.get('A')!.chat.history.messages[turn.userMessageId]?.content, 'Original question');
    await terminal.input('\x03');
    await send(terminal, 'Next question');
    assert.equal(requests[0]?.messages.at(-1)?.content, 'Next question');
  } finally { terminal.close(); }
});

it('edits a saved multiline message without losing formatting, attachments, or the original branch', async () => {
  const original = 'First line\n  Second line\nThird line\n';
  const turn = appendUserAndAssistant(createEmptyChat(), original, 'model', {
    files: [{ type: 'file', id: 'attached-file' }],
  });
  const { client, requests, saved } = mockClient();
  saved.set('A', chatRecord('A', turn.chat));
  const terminal = await renderApp(client, 'A');
  try {
    await terminal.input('\x1b[A');
    assert.equal(requests.length, 0);
    await terminal.input('\x1b[A');
    await terminal.input('\x1b[A');
    await terminal.input('\x1b[F');
    await terminal.input(' revised');
    await terminal.input('\x1b[13;2u');
    await terminal.input('Inserted line');
    assert.equal(requests.length, 0);
    await terminal.input('\r');
    const expected = 'First line\n  Second line revised\nInserted line\nThird line\n';
    assert.deepEqual(requests[0]?.messages, [{ role: 'user', content: expected }]);
    const chat = saved.get('A')!.chat;
    const edited = getActiveBranch(chat).at(-2)!;
    assert.equal(edited.content, expected);
    assert.deepEqual(edited.files, [{ type: 'file', id: 'attached-file' }]);
    assert.equal(chat.history.messages[turn.userMessageId]?.content, original);
  } finally { terminal.close(); }
});

it('cancels a pasted multiline message edit without changing the saved message', async () => {
  const original = 'Original first line\nOriginal second line';
  const turn = appendUserAndAssistant(createEmptyChat(), original, 'model');
  const { client, requests, saved } = mockClient();
  saved.set('A', chatRecord('A', turn.chat));
  const terminal = await renderApp(client, 'A');
  try {
    await terminal.input('\x1b[A');
    await terminal.input('\x15');
    await terminal.input('\x1b[200~Replacement\r\n  Indented replacement\x1b[201~');
    assert.equal(requests.length, 0);
    await terminal.input('\x1b[27u');
    await terminal.input('\x03');
    await send(terminal, 'Follow-up');
    assert.deepEqual(requests[0]?.messages.filter(message => message.role === 'user'), [
      { role: 'user', content: original }, { role: 'user', content: 'Follow-up' },
    ]);
    assert.equal(saved.get('A')!.chat.history.messages[turn.userMessageId]?.content, original);
  } finally { terminal.close(); }
});

it('keeps the composer usable after Up in a new chat or while a response is streaming', async () => {
  const completion = Promise.withResolvers<void>();
  const requests: ChatCompletionRequest[] = [];
  const { client } = mockClient({
    runPersistedChatCompletion: async (payload) => {
      requests.push(payload);
      if (requests.length === 1) await completion.promise;
      return { mode: 'sse' };
    },
  });
  const terminal = await renderApp(client);
  try {
    await terminal.input('\x1b[A');
    await send(terminal, 'First question');
    assert.equal(requests[0]?.messages.at(-1)?.content, 'First question');
    await terminal.input('\x1b[A');
    await send(terminal, 'Queued question');
    assert.equal(requests.length, 1);
    completion.resolve();
    await waitForTerminal(terminal, () => requests.length === 2);
    assert.equal(requests[1]?.messages.at(-1)?.content, 'Queued question');
  } finally { completion.resolve(); await terminal.flush(); terminal.close(); }
});

it('edits and sends multiline chat drafts while preserving shortcuts and line breaks', async () => {
  const { client, requests, saved } = mockClient();
  const terminal = await renderApp(client);
  try {
    await terminal.input('First line');
    await terminal.input('\x1b[13;2u');
    await terminal.input('Second line');
    await terminal.input('\n');
    await terminal.input('Third line');
    assert.equal(requests.length, 0);
    await terminal.input('\x1b[A');
    await terminal.input('\x1b[F');
    await terminal.input(' revised');
    await terminal.input('\x0b');
    assert.ok(terminal.output().includes('Command Palette'));
    await terminal.input('\x1b[27u');
    await terminal.input('\r');
    const expected = 'First line\nSecond line revised\nThird line';
    assert.deepEqual(requests[0]?.messages, [{ role: 'user', content: expected }]);
    assert.equal(saved.get('created')!.chat.title, 'First line Second line revised Third line');
    assert.equal(getActiveBranch(saved.get('created')!.chat)[0]?.content, expected);
  } finally { terminal.close(); }
});

it('pastes multiline code literally and keeps a long draft inside the terminal', async () => {
  const { client, requests } = mockClient();
  const terminal = await renderApp(client);
  const prompt = '// Comment\r\n' + Array.from({ length: 12 }, (_, index) => `  code line ${index + 1}`).join('\r\n') + '\r\n';
  try {
    terminal.clearOutput();
    await terminal.input(`\x1b[200~${prompt}\x1b[201~`);
    assert.equal(requests.length, 0);
    const rows = stripVTControlCharacters(terminal.output()).trimEnd().split('\n').slice(-30);
    assert.ok(rows.some(line => line.includes('code line 12')));
    assert.ok(rows.some(line => line.includes('[Reasoning: default]')));
    await terminal.input('\r');
    assert.deepEqual(requests[0]?.messages, [{ role: 'user', content: prompt.replace(/\r\n/g, '\n') }]);
  } finally { terminal.close(); }
});

it('queues multiline messages without submitting a partial draft', async () => {
  const first = Promise.withResolvers<void>();
  const requests: ChatCompletionRequest[] = [];
  const { client } = mockClient({
    runPersistedChatCompletion: async (payload) => {
      requests.push(payload);
      if (requests.length === 1) await first.promise;
      return { mode: 'sse' };
    },
  });
  const terminal = await renderApp(client);
  try {
    await send(terminal, 'First');
    await terminal.input('Queued first line');
    await terminal.input('\x1b\r');
    await terminal.input('Queued second line');
    assert.equal(requests.length, 1);
    await terminal.input('\r');
    first.resolve();
    await waitForTerminal(terminal, () => requests.length === 2);
    assert.equal(requests[1]?.messages.at(-1)?.content, 'Queued first line\nQueued second line');
  } finally { first.resolve(); await terminal.flush(); terminal.close(); }
});

for (const temporary of [false, true]) {
  it(`reuses an uploaded document in ${temporary ? 'temporary' : 'saved'} chat after clearing the composer`, async () => {
    let uploads = 0;
    const document = { type: 'file', id: 'document', name: 'report.txt' };
    const { client, requests, saved } = mockClient({
      uploadFile: async () => {
        uploads += 1;
        return { id: document.id, filename: document.name };
      },
    });
    const terminal = await renderApp(client);
    try {
      if (temporary) await send(terminal, '/temp');
      await send(terminal, '/attach /tmp/report.txt');
      assert.ok(terminal.output().includes('[File: report.txt]'));
      terminal.clearOutput();
      await terminal.input('Summarize this report');
      await terminal.input('\r');
      const frame = stripVTControlCharacters(terminal.output()).trimEnd().split('\n').slice(-30).join('\n');
      assert.match(frame, /📎 Attached: report\.txt/);
      assert.doesNotMatch(frame, /\[File: report\.txt\]/);

      await send(terminal, 'What does the report conclude?');
      assert.equal(uploads, 1);
      assert.deepEqual(requests.map(request => request.files?.map(file => file.id)), [['document'], ['document']]);
      assert.equal(requests[1]?.user_message?.files, undefined);
      if (!temporary) {
        const users = getActiveBranch(saved.get('created')!.chat).filter(message => message.role === 'user');
        assert.deepEqual(users.map(message => message.files?.map(file => file.id)), [['document'], undefined]);
      }
    } finally { terminal.close(); }
  });

  it(`sends an uploaded image only with its original turn in ${temporary ? 'temporary' : 'saved'} chat`, async () => {
    const { client, requests, saved } = mockClient({
      uploadFile: async () => ({ id: 'image-file', filename: 'screenshot.png', meta: { content_type: 'image/png' } }),
    });
    const terminal = await renderApp(client);
    try {
      if (temporary) await send(terminal, '/temp');
      await send(terminal, '/attach /tmp/screenshot.png');
      await send(terminal, 'Describe this image');
      assert.equal(requests[0]?.files?.[0]?.id, 'image-file');
      await send(terminal, 'Follow-up');
      assert.equal(requests[1]?.files, undefined);
      assert.equal(requests[1]?.user_message?.files, undefined);
      if (!temporary) {
        const users = getActiveBranch(saved.get('created')!.chat).filter(message => message.role === 'user');
        assert.equal(users[0]?.files?.[0]?.id, 'image-file');
        assert.equal(users[1]?.files, undefined);
      }
    } finally { terminal.close(); }
  });

  it(`pastes and sends an image in ${temporary ? 'temporary' : 'saved'} chat without attaching it to later turns`, { skip: process.platform !== 'linux' }, async () => {
    await withClipboardHelpers(async (directory) => {
      await writeClipboardHelper(directory, 'wl-paste', `process.stdout.write(Buffer.from('${clipboardPng.toString('base64')}', 'base64'));`);
      const { client, requests, saved } = mockClient();
      const terminal = await renderApp(client);
      const prompt = temporary ? '' : 'Describe this image';
      const url = `data:image/png;base64,${clipboardPng.toString('base64')}`;
      try {
        if (temporary) await send(terminal, '/temp');
        await terminal.input(prompt);
        if (temporary) await send(terminal, '/paste');
        else await terminal.input('\x16');
        await waitForTerminal(terminal, () => terminal.output().includes('Attached clipboard-'));
        assert.equal(requests.length, 0);
        await terminal.input('\r');
        assert.deepEqual(requests[0]?.messages, [{ role: 'user', content: [
          { type: 'text', text: prompt }, { type: 'image_url', image_url: { url } },
        ] }]);
        assert.equal(requests[0]?.files?.[0]?.type, 'image');
        if (!temporary) {
          assert.equal(Object.values(saved.get('created')!.chat.history.messages).find(message => message.role === 'user')?.files?.[0]?.url, url);
        }
        await send(terminal, 'Follow-up');
        assert.equal(requests[1]?.files, undefined);
        const userMessages = requests[1]?.messages.filter(message => message.role === 'user');
        assert.deepEqual(userMessages, [requests[0]?.messages[0], { role: 'user', content: 'Follow-up' }]);
      } finally { terminal.close(); }
    });
  });
}

it('clears attached files with Ctrl+C before arming exit from an empty composer', async () => {
  const { client, requests } = mockClient();
  const terminal = await renderApp(client);
  try {
    await send(terminal, '/attach /tmp/private.txt');
    assert.ok(terminal.output().includes('[File: private.txt]'));
    assert.ok(terminal.output().includes('Esc to clear'));

    terminal.clearOutput();
    await terminal.input('\x03');
    assert.match(terminal.output(), /Cleared attachments/);
    assert.doesNotMatch(terminal.output(), /Press Ctrl\+C again to exit/);

    await terminal.input('\x03');
    assert.match(terminal.output(), /Press Ctrl\+C again to exit/);
    await send(terminal, 'Send without the file');
    assert.equal(requests.length, 1);
    assert.equal(requests[0]?.files, undefined);
  } finally { terminal.close(); }
});

it('clears a pasted image with Escape while preserving the draft and earlier documents', { skip: process.platform !== 'linux' }, async () => {
  await withClipboardHelpers(async (directory) => {
    await writeClipboardHelper(directory, 'wl-paste', `process.stdout.write(Buffer.from('${clipboardPng.toString('base64')}', 'base64'));`);
    const { client, requests } = mockClient();
    const terminal = await renderApp(client);
    try {
      await send(terminal, '/attach /tmp/private.txt');
      await send(terminal, 'Read this document');
      await terminal.input('Summarize the document');
      await terminal.input('\x16');
      await waitForTerminal(terminal, () => terminal.output().includes('Attached clipboard-'));
      terminal.clearOutput();
      await terminal.input('\x1b');
      await waitForTerminal(terminal, () => terminal.output().includes('Cleared attachments'));

      await terminal.input('\r');
      assert.equal(requests.length, 2);
      assert.deepEqual(requests[1]?.messages.at(-1), { role: 'user', content: 'Summarize the document' });
      assert.deepEqual(requests[1]?.files?.map(file => file.id), ['file']);
      assert.equal(requests[1]?.user_message?.files, undefined);
    } finally { terminal.close(); }
  });
});

it('ignores an image read after switching chats and preserves the prompt while paste is pending', { skip: process.platform !== 'linux' }, async () => {
  await withClipboardHelpers(async (directory) => {
    const releasePath = path.join(directory, 'release');
    await writeClipboardHelper(directory, 'wl-paste', `
      const fs = require('node:fs');
      const timer = setInterval(() => {
        if (!fs.existsSync(${JSON.stringify(releasePath)})) return;
        clearInterval(timer);
        process.stdout.write(Buffer.from('${clipboardPng.toString('base64')}', 'base64'));
      }, 10);
    `);
    const { client, requests } = mockClient();
    const terminal = await renderApp(client);
    try {
      await terminal.input('Unsent question');
      await terminal.input('\x16');
      await terminal.input('\r');
      assert.equal(requests.length, 0);
      assert.ok(terminal.output().includes('Wait for the image paste to finish.'));
      await terminal.input('\x0e');
      terminal.clearOutput();
      await fs.writeFile(releasePath, '');
      await delay(100);
      await terminal.flush();
      await send(terminal, 'New chat question');
      assert.equal(requests[0]?.files, undefined);
      assert.deepEqual(requests[0]?.messages, [{ role: 'user', content: 'New chat question' }]);
    } finally { terminal.close(); }
  });
});

it('loads generated images through the client, displays download errors, and cancels when switching chats', async () => {
  const previousEnv = { TERM: process.env.TERM, TMUX: process.env.TMUX, STY: process.env.STY };
  process.env.TERM = 'xterm-kitty';
  delete process.env.TMUX;
  delete process.env.STY;
  let pendingSignal: AbortSignal | undefined;
  const requests: string[] = [];
  const { client, saved } = mockClient({
    getImageDataUrl: async (url, signal) => {
      requests.push(url);
      if (requests.length === 1) throw new Error('Image not found.');
      pendingSignal = signal;
      return new Promise((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    },
  });
  const turn = appendUserAndAssistant(createEmptyChat(), 'Draw a cat', 'model');
  turn.chat.history.messages[turn.assistantMessageId]!.files = [
    { type: 'image', id: 'generated', name: 'cat.png', url: '/api/v1/files/generated/content' },
  ];
  saved.set('A', chatRecord('A', turn.chat));
  const terminal = await renderApp(client, 'A');
  const clickImage = async () => {
    const rows = stripVTControlCharacters(terminal.output()).trimEnd().split('\n').slice(-30);
    const row = rows.findIndex(line => line.includes('cat.png'));
    assert.ok(row >= 0);
    for (const action of ['press', 'release'] as const) {
      mouseEmitter.emit('mouse', { action, button: 0, x: rows[row]!.indexOf('cat.png') + 1, y: row + 1 });
      await terminal.flush();
    }
  };
  try {
    assert.deepEqual(requests, []);
    await clickImage();
    await waitForTerminal(terminal, () => terminal.output().includes('Image not found.'));
    await clickImage();
    await clickImage();
    assert.equal(requests.length, 2);
    assert.ok(requests.every(url => url === '/api/v1/files/generated/content'));
    assert.equal(pendingSignal?.aborted, false);
    await terminal.input('\x0e');
    assert.equal(pendingSignal?.aborted, true);
  } finally {
    terminal.close();
    for (const [key, value] of Object.entries(previousEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

it('opens the model picker with the advertised shortcut and uses the selection for the first message', async () => {
  const { client, requests, saved } = mockClient({
    listModels: async () => [{ id: 'model' }, { id: 'other-model', name: 'Other model' }],
  });
  const terminal = await renderApp(client);
  try {
    const shortcut = terminal.output().match(/Ctrl\+([A-Z]) models/);
    assert.ok(shortcut);
    await terminal.input('Unsent question');
    terminal.clearOutput();
    await terminal.input(String.fromCharCode(shortcut[1]!.charCodeAt(0) - 64));
    assert.equal(requests.length, 0);
    assert.ok(terminal.output().includes('Models & Parameters'));
    await terminal.input('other');
    await terminal.input('\r');
    await terminal.input('\r');
    assert.equal(requests.length, 1);
    assert.equal(requests[0]?.model, 'other-model');
    assert.ok(requests[0]?.messages.some((message) => message.content === 'Unsent question'));
    assert.deepEqual(saved.get('created')?.chat.models, ['other-model']);
  } finally { terminal.close(); }
});

for (const newChatAction of ['keyboard', 'mouse'] as const) {
  it(`keeps a new draft opened by ${newChatAction} when selecting a model after a sidebar click`, async () => {
    let loads = 0;
    const { client, requests, saved } = mockClient({
      listModels: async () => [{ id: 'model' }, { id: 'other-model' }],
      getChat: async (id) => { loads += 1; return chatRecord(id); },
    });
    const terminal = await renderApp(client);
    try {
      mouseEmitter.emit('mouse', { action: 'press', button: 0, x: 5, y: 11 });
      await terminal.flush();
      assert.equal(loads, 1);
      if (newChatAction === 'keyboard') {
        await terminal.input('\x0e');
      } else {
        const rows = stripVTControlCharacters(terminal.output()).trimEnd().split('\n').slice(-30);
        const headingRow = rows.findIndex((row) => row.includes('─ Chats ─'));
        assert.ok(headingRow >= 0);
        assert.ok(rows[headingRow + 1]?.includes('+ New Chat'));
        mouseEmitter.emit('mouse', { action: 'press', button: 0, x: 5, y: headingRow + 2 });
        await terminal.flush();
        await terminal.flush();
      }
      await terminal.input('New draft question');
      await terminal.input('\x10');
      await terminal.input('other');
      await terminal.input('\r');
      assert.equal(loads, 1);
      await terminal.input('\r');
      assert.equal(requests[0]?.model, 'other-model');
      assert.ok(requests[0]?.messages.some((message) => message.content === 'New draft question'));
      assert.deepEqual(saved.get('created')?.chat.models, ['other-model']);
    } finally { terminal.close(); }
  });
}

it('keeps the prompt unsent until temporary-chat policy loads', async () => {
  const session = Promise.withResolvers<SessionUser>();
  let creates = 0;
  const { client, requests } = mockClient({
    getSessionUser: () => session.promise,
    createChat: async () => { creates += 1; return chatRecord('created'); },
  });
  const terminal = await renderApp(client);
  try {
    await send(terminal, 'Private question');
    assert.equal(creates, 0);
    assert.equal(requests.length, 0);
    session.resolve({ id: 'user', role: 'user', name: 'User', email: 'user@example.com', permissions: { chat: { temporary: true, temporary_enforced: true } } });
    await terminal.flush();
    await terminal.input('\r');
    assert.equal(creates, 0);
    assert.equal(requests.length, 1);
    assert.ok(requests[0]?.messages.some((message) => message.content === 'Private question'));
  } finally { terminal.close(); }
});

it('retries a failed startup without losing the prompt or bypassing temporary-chat policy', async () => {
  const session = Promise.withResolvers<SessionUser>();
  const unavailable = new ApiError(503, 'Service unavailable');
  let modelRequests = 0;
  let sidebarRequests = 0;
  let creates = 0;
  const { client, requests } = mockClient({
    getSessionUser: () => session.promise,
    listModels: async () => {
      if (++modelRequests === 1) throw unavailable;
      return [{ id: 'model' }];
    },
    listChats: async () => {
      if (++sidebarRequests === 1) throw unavailable;
      return [{ id: 'A', title: 'Recovered chat', created_at: 1, updated_at: 1 }];
    },
    createChat: async () => { creates += 1; return chatRecord('created'); },
  });
  const terminal = await renderApp(client);
  try {
    await waitForTerminal(terminal, () => terminal.output().includes('Service unavailable'));
    assert.match(terminal.output(), /Retry connection \(Ctrl\+R\)/);
    await send(terminal, 'Unsent prompt');
    await terminal.input('\x12');
    await waitForTerminal(terminal, () => modelRequests === 2);
    await terminal.input('\r');
    assert.equal(requests.length, 0);

    session.resolve({
      id: 'user', role: 'user', name: 'User', email: 'user@example.com',
      permissions: { chat: { temporary: true, temporary_enforced: true } },
    });
    await waitForTerminal(terminal, () => terminal.output().includes('Recovered chat'));
    await terminal.input('\r');
    assert.equal(creates, 0);
    assert.equal(requests.length, 1);
    assert.ok(requests[0]?.messages.some((message) => message.content === 'Unsent prompt'));
  } finally { terminal.close(); }
});

it('does not let a late chat response overwrite a new draft', async () => {
  const pending = Promise.withResolvers<ChatResponse>();
  let signal: AbortSignal | undefined;
  const { client } = mockClient({ getChat: (_id, nextSignal) => { signal = nextSignal; return pending.promise; } });
  const terminal = await renderApp(client);
  try {
    await terminal.input('\t');
    await terminal.input('\x1b[B');
    await terminal.input('\r');
    await terminal.input('\x0e');
    assert.equal(signal?.aborted, true);
    terminal.clearOutput();
    pending.resolve(chatRecord('A'));
    await terminal.flush();
    assert.equal(terminal.output().includes('CHAT-A'), false);
    await send(terminal, 'New draft prompt');
  } finally { terminal.close(); }
});

it('preserves the previous conversation and draft when loading another chat fails', async () => {
  const pending = Promise.withResolvers<ChatResponse>();
  let firstLoad = true;
  const { client, requests } = mockClient({
    listChats: async () => ['A', 'B'].map(id => ({ id, title: `CHAT-${id}`, created_at: 1, updated_at: 1 })),
    getChat: async (id) => {
      if (id === 'A' || !firstLoad) return chatRecord(id);
      firstLoad = false;
      return pending.promise;
    },
  });
  const terminal = await renderApp(client, 'A');
  try {
    await waitForTerminal(terminal, () => terminal.output().includes('CHAT-B'));
    await terminal.flush();
    await terminal.input('Unsent question');
    mouseEmitter.emit('mouse', { action: 'press', button: 0, x: 5, y: 12 });
    await terminal.flush();
    await terminal.input('\x1b[Z');
    await terminal.input('Question for B');
    pending.reject(new Error('Chat unavailable'));
    await terminal.flush();
    assert.ok(terminal.output().includes('Chat unavailable'));
    await terminal.input('\r');
    assert.equal(requests[0]?.chat_id, 'A');
    assert.ok(requests[0]?.messages.some(message => message.content === 'Unsent question'));
    mouseEmitter.emit('mouse', { action: 'press', button: 0, x: 5, y: 12 });
    await terminal.flush();
    await terminal.flush();
    await terminal.input('\r');
    assert.equal(requests[1]?.chat_id, 'B', stripVTControlCharacters(terminal.output()).split('\n').slice(-30).join('\n'));
    assert.ok(requests[1]?.messages.some(message => message.content === 'Question for B'));
  } finally { terminal.close(); }
});

it('shows loading feedback immediately and keeps a prompt typed while switching chats', async () => {
  const pending = Promise.withResolvers<ChatResponse>();
  const turn = appendUserAndAssistant(createEmptyChat(), 'Previous conversation', 'model');
  const { client, requests } = mockClient({
    listChats: async () => ['A', 'B'].map(id => ({ id, title: `CHAT-${id}`, created_at: 1, updated_at: 1 })),
    getChat: async (id) => id === 'A' ? chatRecord(id, turn.chat) : pending.promise,
  });
  const terminal = await renderApp(client, 'A');
  await waitForTerminal(terminal, () => terminal.output().includes('CHAT-B') && terminal.output().includes('Previous conversation'));
  try {
    await terminal.flush();
    terminal.clearOutput();
    mouseEmitter.emit('mouse', { action: 'press', button: 0, x: 5, y: 12 });
    await terminal.flush();
    await terminal.flush();
    assert.ok(terminal.output().includes('Loading chat...'), stripVTControlCharacters(terminal.output()));
    assert.ok(terminal.output().includes('CHAT-B'));
    const frame = stripVTControlCharacters(terminal.output()).trimEnd().split('\n').slice(-30).join('\n');
    assert.equal(frame.includes('Previous conversation'), false);
    await terminal.input('\x1b[Z');
    await terminal.input('Next question');
    await terminal.input('\r');
    assert.equal(requests.length, 0);
    pending.resolve(chatRecord('B'));
    await terminal.flush();
    await terminal.input('\r');
    assert.ok(requests[0]?.messages.some(message => message.content === 'Next question'));
  } finally { pending.resolve(chatRecord('B')); terminal.close(); }
});

it('cancels superseded chat loads and ignores their late responses', async () => {
  const pending = new Map(['A', 'B'].map(id => [id, Promise.withResolvers<ChatResponse>()]));
  const signals = new Map<string, AbortSignal | undefined>();
  const { client } = mockClient({
    listChats: async () => ['A', 'B'].map(id => ({ id, title: `CHAT-${id}`, created_at: 1, updated_at: 1 })),
    getChat: (id, signal) => { signals.set(id, signal); return pending.get(id)!.promise; },
  });
  const terminal = await renderApp(client);
  await waitForTerminal(terminal, () => terminal.output().includes('CHAT-B'));
  try {
    mouseEmitter.emit('mouse', { action: 'press', button: 0, x: 5, y: 11 });
    await terminal.flush();
    mouseEmitter.emit('mouse', { action: 'press', button: 0, x: 5, y: 12 });
    await terminal.flush();
    assert.equal(signals.get('A')?.aborted, true);
    assert.equal(signals.get('B')?.aborted, false);
    pending.get('B')!.resolve(chatRecord('B'));
    await terminal.flush();
    terminal.clearOutput();
    pending.get('A')!.resolve(chatRecord('A'));
    await terminal.flush();
    assert.equal(terminal.output().includes('CHAT-A'), false);
  } finally { terminal.close(); }
});

it('isolates drafts and reuses only active-branch documents when switching chats', async () => {
  const { client, requests, saved } = mockClient();
  const terminal = await renderApp(client);
  try {
    await send(terminal, '/attach /tmp/private.txt');
    await terminal.input('\t');
    await terminal.input('\x1b[B');
    await terminal.input('\r');
    await send(terminal, 'No private file');
    assert.equal(requests[0]?.files, undefined);
    const knowledge = { type: 'collection', id: 'saved-kb' } as const;
    const document = { type: 'file', id: 'saved-document', name: 'notes.txt' } as const;
    const otherDocument = { type: 'file', id: 'other-branch', name: 'draft.txt' } as const;
    const turn = appendUserAndAssistant(createEmptyChat({ model: 'model' }), 'Use these notes', 'model', { files: [document] });
    const alternate = createEditedUserBranch(turn.chat, turn.userMessageId, 'Use another file', 'model');
    alternate.chat.history.messages[alternate.userMessageId]!.files = [otherDocument];
    alternate.chat.history.currentId = turn.assistantMessageId;
    alternate.chat.files = [
      knowledge,
      document,
      otherDocument,
      { type: 'file', id: 'unlinked-pdf', name: 'unlinked.pdf' },
      { type: 'image', id: 'pasted-image', url: 'data:image/png;base64,example' },
      { type: 'file', id: 'uploaded-image', name: 'screenshot.png' },
      { type: 'file', id: 'image-metadata', name: 'Screenshot', file: { meta: { content_type: 'image/png' } } },
    ];
    saved.set('A', chatRecord('A', alternate.chat));
    terminal.clearOutput();
    await terminal.input('\t');
    await terminal.input('\r');
    await send(terminal, 'Use saved notes and knowledge');
    assert.deepEqual(requests[1]?.files, [knowledge, document]);
    assert.equal(requests[1]?.user_message?.files, undefined);
    assert.doesNotMatch(terminal.output(), /Attached: \[(?:File|KB):/);
  } finally { terminal.close(); }
});

it('restores unsent text, selected files, and cleared chat context for each saved chat', async () => {
  const previousFile = { type: 'file', id: 'previous-file', name: 'previous.txt' } as const;
  const { chat } = appendUserAndAssistant(createEmptyChat({ model: 'model' }), 'Read this file', 'model', {
    files: [previousFile],
  });
  const { client, requests, saved } = mockClient({
    listChats: async () => ['A', 'B'].map(id => ({ id, title: `CHAT-${id}`, created_at: 1, updated_at: 1 })),
    uploadFile: async (filePath) => ({ id: path.basename(filePath), filename: path.basename(filePath) }),
  });
  saved.set('A', chatRecord('A', chat));
  saved.set('B', chatRecord('B'));
  const terminal = await renderApp(client, 'A');
  try {
    await waitForTerminal(terminal, () => terminal.output().includes('Read this file'));
    await send(terminal, '/clear-attachments');
    await send(terminal, '/attach /tmp/a.txt');
    await terminal.input('Draft for A');

    mouseEmitter.emit('mouse', { action: 'press', button: 0, x: 5, y: 12 });
    await terminal.flush();
    await terminal.flush();
    await send(terminal, '/attach /tmp/b.txt');
    await terminal.input('Draft for B');
    await terminal.input('\x0e');

    mouseEmitter.emit('mouse', { action: 'press', button: 0, x: 5, y: 11 });
    await terminal.flush();
    await terminal.flush();
    await terminal.input('\r');
    assert.equal(requests[0]?.chat_id, 'A', stripVTControlCharacters(terminal.output()).split('\n').slice(-30).join('\n'));
    assert.equal(requests[0]?.user_message?.content, 'Draft for A');
    assert.deepEqual(requests[0]?.files?.map(file => file.id), ['a.txt']);

    mouseEmitter.emit('mouse', { action: 'press', button: 0, x: 5, y: 12 });
    await terminal.flush();
    await terminal.flush();
    await terminal.input('\r');
    assert.equal(requests[1]?.chat_id, 'B');
    assert.equal(requests[1]?.user_message?.content, 'Draft for B');
    assert.deepEqual(requests[1]?.files?.map(file => file.id), ['b.txt']);
  } finally { terminal.close(); }
});

it('uses the attachment snapshot captured when a prompt was queued', async () => {
  const first = Promise.withResolvers<void>();
  const requests: ChatCompletionRequest[] = [];
  const { client } = mockClient({
    runPersistedChatCompletion: async (payload) => {
      requests.push(payload);
      if (requests.length === 1) await first.promise;
      return { mode: 'sse' };
    },
  });
  const terminal = await renderApp(client);
  try {
    await send(terminal, 'First');
    await send(terminal, 'Queued without attachments');
    await send(terminal, '/attach /tmp/later.txt');
    await send(terminal, 'Queued with a file');
    await send(terminal, 'Queued follow-up to the file');
    await send(terminal, '/clear-attachments');
    await send(terminal, 'Queued after clearing files');
    first.resolve();
    await waitForTerminal(terminal, () => requests.length === 5);
    assert.deepEqual(requests.map(request => request.files?.map(file => file.id)), [undefined, undefined, ['file'], ['file'], undefined]);
    assert.deepEqual(requests.map(request => request.user_message?.files?.map(file => file.id)), [undefined, undefined, ['file'], undefined, undefined]);
  } finally { terminal.close(); }
});

it('preserves queued messages and the typed draft when generation is cancelled', async () => {
  const first = Promise.withResolvers<void>();
  const requests: ChatCompletionRequest[] = [];
  const { client } = mockClient({
    runPersistedChatCompletion: async (payload) => {
      requests.push(payload);
      if (requests.length === 1) await first.promise;
      return { mode: 'sse' };
    },
  });
  const terminal = await renderApp(client);
  try {
    await send(terminal, 'First');
    await send(terminal, 'Queued prompt');
    await terminal.input('Typed draft');
    await terminal.input('\x03');
    assert.ok(terminal.output().includes('Typed draft'));
    assert.ok(terminal.output().includes('Queued prompt'));
    await terminal.input('\x15');
    await terminal.input('\r');
    assert.equal(requests.length, 2);
    assert.ok(requests[1]?.messages.some((message) => message.content === 'Queued prompt'));
  } finally { first.resolve(); await terminal.flush(); terminal.close(); }
});

for (const temporary of [false, true]) {
  it(`shows an interrupted ${temporary ? 'temporary' : 'saved'} reply and pauses queued messages`, async () => {
    const finish = Promise.withResolvers<void>();
    let completions = 0;
    const transport = new OpenWebUIClient({
      url: 'https://example.invalid',
      fetchImpl: async () => {
        completions += 1;
        const body = new ReadableStream<Uint8Array>({
          async start(controller) {
            controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"Partial reply"}}]}\n\n'));
            await finish.promise;
            controller.close();
          },
        });
        return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });
      },
    });
    const { client, saved } = mockClient({
      runPersistedChatCompletion: transport.runPersistedChatCompletion.bind(transport),
      runTemporaryChatCompletion: transport.runTemporaryChatCompletion.bind(transport),
    });
    const terminal = await renderApp(client);
    try {
      if (temporary) await send(terminal, '/temp');
      await send(terminal, 'First prompt');
      await waitForTerminal(terminal, () => terminal.output().includes('Partial reply'));
      await send(terminal, 'Queued prompt');
      terminal.clearOutput();
      finish.resolve();
      await waitForTerminal(terminal, () => terminal.output().includes('Enter to resume queued messages'));
      const frame = stripVTControlCharacters(terminal.output()).trimEnd().split('\n').slice(-30).join('\n');
      assert.match(frame, /Error: Response stream ended before completion/);
      assert.match(frame, /Partial reply/);
      assert.match(frame, /Queued prompt/);
      assert.equal(completions, 1);
      if (!temporary) {
        const created = saved.get('created');
        assert.ok(created);
        assert.equal(getActiveBranch(created.chat).at(-1)?.done, false);
      }
    } finally {
      finish.resolve();
      terminal.close();
    }
  });
}

it('persists system prompt and model parameter edits and uses them for completions', async () => {
  const { client, saved, requests } = mockClient();
  const terminal = await renderApp(client, 'A');
  try {
    await send(terminal, '/system Saved system prompt');
    await send(terminal, '/params');
    await terminal.input('\x15');
    await terminal.input('0.7');
    for (let index = 0; index < 4; index += 1) await terminal.input('\x1b[B');
    await terminal.input('high');
    await terminal.input('\x1b[B');
    await terminal.input('false');
    await terminal.input('\r');
    await terminal.flush();
    assert.equal(saved.get('A')?.chat.system, 'Saved system prompt');
    assert.equal(saved.get('A')?.chat.params?.temperature, 0.7);
    assert.equal(saved.get('A')?.chat.params?.reasoning_effort, 'high');
    assert.equal(saved.get('A')?.chat.params?.think, false);
    assert.equal(requests.length, 0);
    await send(terminal, 'Use these settings');
    assert.deepEqual(requests[0]?.params, { temperature: 0.7, reasoning_effort: 'high', think: false });
  } finally { terminal.close(); }
});

it('cycles reasoning effort from the composer and sets it by command without sending the draft', async () => {
  const { client, saved, requests } = mockClient({
    getUserSettings: async () => ({ ui: { params: { reasoning_effort: 'medium' } } }),
  });
  saved.get('A')!.chat.params = { temperature: 0.4 };
  const terminal = await renderApp(client, 'A');
  try {
    await terminal.input('Unsent draft');
    for (const effort of ['low', 'medium', 'high', 'default']) {
      const rows = stripVTControlCharacters(terminal.output()).trimEnd().split('\n').slice(-30);
      const row = rows.findIndex(line => line.includes('[Reasoning:'));
      assert.ok(row >= 0);
      for (const action of ['press', 'release'] as const) {
        mouseEmitter.emit('mouse', { action, button: 0, x: rows[row]!.indexOf('[Reasoning:') + 2, y: row + 1 });
        await terminal.flush();
      }
      assert.equal(saved.get('A')!.chat.params?.reasoning_effort, effort === 'default' ? undefined : effort);
      assert.equal(saved.get('A')!.chat.params?.temperature, 0.4);
      assert.ok(terminal.output().includes('Unsent draft'));
    }
    assert.equal(requests.length, 0);
    await terminal.input('\x15');
    await terminal.input('/rea');
    await terminal.input('\t');
    await terminal.input('\r');
    assert.equal(saved.get('A')!.chat.params?.reasoning_effort, 'low');
    await send(terminal, '/reasoning xhigh');
    assert.equal(requests.length, 0);
    await send(terminal, 'Use more reasoning');
    assert.deepEqual(requests[0]?.params, { temperature: 0.4, reasoning_effort: 'xhigh' });
    await send(terminal, '/reasoning default');
    await send(terminal, 'Use inherited reasoning');
    assert.deepEqual(requests[1]?.params, { temperature: 0.4, reasoning_effort: 'medium' });
  } finally { terminal.close(); }
});

it('changes reasoning effort during a temporary response for the next message', async () => {
  const first = Promise.withResolvers<void>();
  const requests: ChatCompletionRequest[] = [];
  const { client, saved } = mockClient({
    runTemporaryChatCompletion: async (payload) => {
      requests.push(payload);
      if (requests.length === 1) await first.promise;
      return { mode: 'sse' };
    },
  });
  const terminal = await renderApp(client);
  try {
    await send(terminal, '/temp');
    await send(terminal, 'First');
    await send(terminal, '/reasoning high');
    assert.equal(requests.length, 1);
    assert.equal(requests[0]?.params?.reasoning_effort, undefined);
    first.resolve();
    await terminal.flush();
    await send(terminal, 'Second');
    assert.equal(requests[1]?.params?.reasoning_effort, 'high');
    assert.equal(saved.size, 1);
  } finally { first.resolve(); await terminal.flush(); terminal.close(); }
});

it('cycles reasoning effort with Alt+T while preserving the draft and reasoning visibility', async () => {
  const turn = appendUserAndAssistant(createEmptyChat(), 'Question', 'model');
  const assistant = turn.chat.history.messages[turn.assistantMessageId]!;
  assistant.content = 'Answer';
  assistant.reasoning_content = 'A detailed explanation of the reasoning.';
  assistant.done = true;
  const { client, saved, requests } = mockClient();
  saved.set('A', chatRecord('A', turn.chat));
  const terminal = await renderApp(client, 'A');
  try {
    await terminal.input('Unsent draft');
    for (const effort of ['low', 'medium', 'high', 'default']) {
      terminal.clearOutput();
      await terminal.input('\x1bt');
      assert.equal(saved.get('A')!.chat.params?.reasoning_effort, effort === 'default' ? undefined : effort);
      assert.ok(terminal.output().includes('Unsent draft'));
    }
    await terminal.input('\t');
    await terminal.input('\t');
    terminal.clearOutput();
    await terminal.input('\x1bt');
    assert.equal(saved.get('A')!.chat.params?.reasoning_effort, 'low');
    assert.ok(terminal.output().includes('◇ Thinking'));
    await terminal.input('t');
    assert.ok(terminal.output().includes(assistant.reasoning_content));
    assert.equal(saved.get('A')!.chat.params?.reasoning_effort, 'low');
    assert.equal(requests.length, 0);
  } finally { terminal.close(); }
});

it('reports export errors without an unhandled rejection', async () => {
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'owcli-export-'));
  const { client } = mockClient();
  const terminal = await renderApp(client);
  try {
    await send(terminal, `/export ${path.join(temporary, 'missing', 'chat.md')}`);
    await new Promise((resolve) => setTimeout(resolve, 30));
    await terminal.flush();
    assert.ok(terminal.output().includes('ENOENT'));
  } finally { terminal.close(); await fs.rm(temporary, { recursive: true, force: true }); }
});

it('preserves settings edited during an SSE response through its final save', async () => {
  const finished = Promise.withResolvers<void>();
  let callbacks: Parameters<OpenWebUIClient['runPersistedChatCompletion']>[1];
  const { client, saved } = mockClient({
    runPersistedChatCompletion: async (_payload, nextCallbacks) => {
      callbacks = nextCallbacks;
      await finished.promise;
      return { mode: 'sse' };
    },
  });
  saved.get('A')!.chat.system = 'Old system';
  const terminal = await renderApp(client, 'A');
  try {
    await send(terminal, 'Generate');
    await send(terminal, '/system New system');
    callbacks!.onStreamEvent?.({ type: 'delta', content: 'Answer' });
    await terminal.flush();
    finished.resolve();
    await terminal.flush();
    assert.equal(saved.get('A')?.chat.system, 'New system');
  } finally { finished.resolve(); await terminal.flush(); terminal.close(); }
});

it('closes an obsolete tool interaction after its socket fails', async () => {
  let interaction: Promise<unknown> | undefined;
  let response: unknown;
  const { client } = mockClient({
    runTemporaryChatCompletion: async (_payload, callbacks) => {
      interaction = callbacks!.onToolCall!({ id: 'call', name: 'write_file', kind: 'approval', arguments: {}, signal: callbacks?.signal });
      void interaction.then((value) => { response = value; });
      throw new Error('Socket disconnected');
    },
  });
  const terminal = await renderApp(client);
  try {
    await send(terminal, '/temp');
    await send(terminal, 'Generate');
    await terminal.flush();
    assert.ok(interaction);
    assert.deepEqual(response, { action: 'reject' });
    terminal.clearOutput();
    await terminal.input('Another prompt');
    assert.equal(terminal.output().includes('Approve write_file?'), false);
  } finally { terminal.close(); }
});

it('ignores rename completion after the user has switched to a new draft', async () => {
  const renamed = Promise.withResolvers<ChatResponse>();
  const { client } = mockClient({ updateChat: () => renamed.promise });
  const terminal = await renderApp(client, 'A');
  try {
    await terminal.input('\t');
    await terminal.input('\x1b[B');
    await terminal.input('r');
    await terminal.input('\x15');
    await terminal.input('Renamed-A');
    await terminal.input('\r');
    await terminal.input('\x0e');
    terminal.clearOutput();
    renamed.resolve(chatRecord('A'));
    await terminal.flush();
    assert.equal(terminal.output().includes('Renamed-A'), false);
  } finally { terminal.close(); }
});

it('refuses to delete the active chat while it contains queued messages', async () => {
  const first = Promise.withResolvers<void>();
  let deletes = 0;
  const { client } = mockClient({
    runPersistedChatCompletion: async () => { await first.promise; return { mode: 'sse' }; },
    deleteChat: async () => { deletes += 1; return true; },
  });
  const terminal = await renderApp(client, 'A');
  try {
    await send(terminal, 'First');
    await send(terminal, 'Queued prompt');
    await terminal.input('\t');
    await terminal.input('\x1b[B');
    await terminal.input('d');
    await terminal.input('y');
    assert.equal(deletes, 0);
    assert.ok(terminal.output().includes('Queued prompt'));
  } finally { first.resolve(); await terminal.flush(); terminal.close(); }
});

it('does not overwrite a chat title edited while SSE generation is active', async () => {
  const finished = Promise.withResolvers<void>();
  let callbacks: Parameters<OpenWebUIClient['runPersistedChatCompletion']>[1];
  const { client, saved } = mockClient({
    runPersistedChatCompletion: async (_payload, nextCallbacks) => {
      callbacks = nextCallbacks;
      await finished.promise;
      return { mode: 'sse' };
    },
  });
  const terminal = await renderApp(client, 'A');
  try {
    await send(terminal, 'Generate');
    await terminal.input('\t');
    await terminal.input('\x1b[B');
    await terminal.input('r');
    await terminal.input('\x15');
    await terminal.input('Renamed during stream');
    await terminal.input('\r');
    callbacks!.onStreamEvent?.({ type: 'delta', content: 'Answer' });
    await terminal.flush();
    finished.resolve();
    await terminal.flush();
    assert.equal(saved.get('A')?.chat.title, 'Renamed during stream');
  } finally { finished.resolve(); await terminal.flush(); terminal.close(); }
});
