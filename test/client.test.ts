import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { OpenWebUIClient, type WebSocketLike } from '../src/api/client.js';
import type { ChatMessageNode, StreamEvent, ToolInteractionRequest } from '../src/api/types.js';

describe('OpenWebUIClient image loading', () => {
  it('resolves generated image URLs and sends credentials only to the server origin', async () => {
    const requests: Array<{ url: string; init?: RequestInit }> = [];
    const bytes = Buffer.from([137, 80, 78, 71]);
    const client = new OpenWebUIClient({
      url: 'https://webui.example/app', token: 'test-token', headers: { 'X-Access-Key': 'test-key' },
      fetchImpl: async (input, init) => {
        requests.push({ url: String(input), init });
        return new Response(bytes, { headers: { 'Content-Type': 'image/png; charset=binary' } });
      },
    });
    for (const source of ['/api/v1/files/image/content', 'images/generated.png',
      'https://webui.example/cache/image.png', 'https://images.example/image.png', '//images.example/image.png']) {
      assert.equal(await client.getImageDataUrl(source), `data:image/png;base64,${bytes.toString('base64')}`);
    }
    assert.deepEqual(requests.map(({ url }) => url), [
      'https://webui.example/api/v1/files/image/content', 'https://webui.example/app/images/generated.png',
      'https://webui.example/cache/image.png', 'https://images.example/image.png', 'https://images.example/image.png',
    ]);
    requests.forEach(({ init }, index) => {
      const headers = new Headers(init?.headers);
      assert.equal(headers.get('Authorization'), index < 3 ? 'Bearer test-token' : null);
      assert.equal(headers.get('X-Access-Key'), index < 3 ? 'test-key' : null);
      assert.equal(init?.redirect, 'error');
      assert.equal(init?.credentials, 'omit');
    });
  });

  it('rejects unsupported URLs, failed downloads, empty images, and non-image responses', async () => {
    let response = new Response('denied', { status: 403 });
    const client = new OpenWebUIClient({ url: 'https://webui.example', fetchImpl: async () => response });
    for (const source of ['file:///tmp/image.png', 'data:image/png;base64,AAAA', 'https://user:password@webui.example/image']) {
      await assert.rejects(client.getImageDataUrl(source), /cannot be previewed/);
    }
    await assert.rejects(client.getImageDataUrl('/image'), /HTTP 403/);
    response = new Response('<html>Sign in</html>', { headers: { 'Content-Type': 'text/html' } });
    await assert.rejects(client.getImageDataUrl('/image'), /cannot be previewed/);
    response = new Response('Invalid image bytes', { headers: { 'Content-Type': 'application/octet-stream' } });
    await assert.rejects(client.getImageDataUrl('/api/v1/files/image/content'), /cannot be previewed/);
    response = new Response('', { headers: { 'Content-Type': 'image/png' } });
    await assert.rejects(client.getImageDataUrl('/image'), /cannot be previewed/);
  });

  it('limits downloads using both the declared size and streamed bytes', async () => {
    for (const declaredSize of [true, false]) {
      let cancelled = false;
      const client = new OpenWebUIClient({ url: 'https://webui.example', fetchImpl: async () => new Response(
        new ReadableStream({
          pull(controller) { controller.enqueue(new Uint8Array(1024 * 1024)); },
          cancel() { cancelled = true; },
        }),
        { headers: { 'Content-Type': 'image/png', ...(declaredSize ? { 'Content-Length': String(21 * 1024 * 1024) } : {}) } },
      ) });
      await assert.rejects(client.getImageDataUrl('/image'), /exceeds 20 MiB/);
      assert.equal(cancelled, true);
    }
  });

  it('cancels pending image downloads', async () => {
    const controller = new AbortController();
    let started = false;
    const client = new OpenWebUIClient({ url: 'https://webui.example', fetchImpl: async (_input, init) => {
      started = true;
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
      });
    } });
    const pending = client.getImageDataUrl('/image', controller.signal);
    const rejected = assert.rejects(pending, { name: 'AbortError' });
    controller.abort();
    await rejected;
    assert.equal(started, true);
    await assert.rejects(client.getImageDataUrl('/image', controller.signal), { name: 'AbortError' });
  });
});

describe('OpenWebUIClient folder pagination', () => {
  it('fetches all pages of folder chats beyond the 10-item page cap', async () => {
    const pagesSeen: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      pagesSeen.push(url);
      if (url.includes('page=1')) {
        const items = Array.from({ length: 10 }, (_, i) => ({
          id: `c${i + 1}`,
          title: `Chat ${i + 1}`,
          created_at: 1,
          updated_at: 1,
        }));
        return new Response(JSON.stringify(items), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('page=2')) {
        const items = Array.from({ length: 4 }, (_, i) => ({
          id: `c${i + 11}`,
          title: `Chat ${i + 11}`,
          created_at: 1,
          updated_at: 1,
        }));
        return new Response(JSON.stringify(items), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('[]', {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };

    const client = new OpenWebUIClient({
      url: 'http://localhost:3000',
      token: 'sk-test',
      fetchImpl: mockFetch,
    });

    const chats = await client.listAllFolderChats('folder-1');
    assert.equal(chats.length, 14);
    assert.equal(chats[0]?.id, 'c1');
    assert.equal(chats[13]?.id, 'c14');
    assert.equal(pagesSeen.length, 2);
  });

  it('polls Path A background chat completions until task completes', async () => {
    let pollCount = 0;
    const seenBodies: Array<Record<string, unknown>> = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith('/api/chat/completions')) {
        seenBodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
        return new Response(
          JSON.stringify({ status: true, task_ids: ['t1'], chat_id: 'chat-1' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/api/tasks/chat/chat-1')) {
        pollCount += 1;
        return new Response(
          JSON.stringify({ task_ids: pollCount < 2 ? ['t1'] : [] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/api/v1/chats/chat-1')) {
        const done = pollCount >= 2;
        return new Response(
          JSON.stringify({
            id: 'chat-1',
            user_id: 'u1',
            title: 'Tool Run',
            created_at: 1,
            updated_at: 2,
            chat: {
              id: 'chat-1',
              title: 'Tool Run',
              tags: [],
              models: ['gpt-5'],
              history: {
                currentId: 'a1',
                messages: {
                  u1: { id: 'u1', parentId: null, childrenIds: ['a1'], role: 'user', content: 'Hi', timestamp: 1 },
                  a1: {
                    id: 'a1',
                    parentId: 'u1',
                    childrenIds: [],
                    role: 'assistant',
                    content: done ? 'Done with tool!' : 'Working...',
                    done,
                    timestamp: 2,
                  },
                },
              },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('not found', { status: 404 });
    };

    const client = new OpenWebUIClient({
      url: 'http://localhost:3000',
      token: 'sk-test',
      fetchImpl: mockFetch,
    });

    const progressUpdates: string[] = [];
    const result = await client.runPersistedChatCompletion(
      {
        model: 'gpt-5',
        messages: [{ role: 'user', content: 'Hi' }],
        chat_id: 'chat-1',
        id: 'a1',
        session_id: 'owcli-sess',
        tool_ids: ['my_tool'],
      },
      {
        pollIntervalMs: 5,
        onChatUpdate: (c) => {
          const msg = c.chat.history.messages.a1;
          if (msg) progressUpdates.push(msg.content);
        },
      },
    );

    assert.equal(result.mode, 'persisted');
    assert.equal(seenBodies[0]?.session_id, 'owcli-sess');
    assert.deepEqual(seenBodies[0]?.tool_ids, ['my_tool']);
    assert.ok(progressUpdates.includes('Working...'));
    assert.equal(result.chat.chat.history.messages.a1?.content, 'Done with tool!');
    assert.equal(result.chat.chat.history.messages.a1?.done, true);
  });

  it('fetches folder details including data.model_ids via getFolder', async () => {
    let requestedUrl = '';
    const mockFetch: typeof fetch = async (input) => {
      requestedUrl = String(input);
      return new Response(
        JSON.stringify({
          id: 'folder-1',
          name: 'Research',
          data: { model_ids: ['claude-sonnet', 'gpt-4o'] },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const client = new OpenWebUIClient({
      url: 'http://localhost:3000',
      token: 'sk-test',
      fetchImpl: mockFetch,
    });

    const folder = await client.getFolder('folder-1');
    assert.equal(requestedUrl, 'http://localhost:3000/api/v1/folders/folder-1');
    assert.deepEqual(folder.data?.model_ids, ['claude-sonnet', 'gpt-4o']);
  });
});

class FakeSocket implements WebSocketLike {
  readonly sent: string[] = [];
  closed = false;
  private listeners = new Map<string, Set<(event: { data?: unknown }) => void>>();

  constructor(public readonly url: string) {}

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.closed = true;
    this.emit('close', {});
  }

  addEventListener(
    type: 'open' | 'message' | 'close' | 'error',
    listener: (event: { data?: unknown }) => void,
  ): void {
    if (!this.listeners.has(type)) {
      this.listeners.set(type, new Set());
    }
    this.listeners.get(type)!.add(listener);
  }

  removeEventListener(
    type: 'open' | 'message' | 'close' | 'error',
    listener: (event: { data?: unknown }) => void,
  ): void {
    this.listeners.get(type)?.delete(listener);
  }

  emit(type: 'open' | 'message' | 'close' | 'error', event: { data?: unknown }): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) {
      listener(event);
    }
  }
}

describe('OpenWebUIClient temporary chats', () => {
  it('streams temporary chats over Socket.IO, answers acks, and skips DB endpoints', async () => {
    const sockets: FakeSocket[] = [];
    const seenRequests: Array<{ url: string; body: Record<string, unknown> }> = [];
    let activeSocket: FakeSocket | undefined;

    class MockWebSocket extends FakeSocket {
      constructor(url: string) {
        super(url);
        sockets.push(this);
        activeSocket = this;
        queueMicrotask(() => {
          this.emit('message', { data: '0{"sid":"eio-1","pingInterval":25000}' });
        });
      }

      override send(data: string): void {
        super.send(data);
        if (data.startsWith('40')) {
          queueMicrotask(() => {
            this.emit('message', { data: '40{"sid":"sio-temp-1"}' });
          });
        }
      }
    }

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      seenRequests.push({ url, body });

      queueMicrotask(() => {
        const chatId = String(body.chat_id);
        const msgId = String(body.id);
        activeSocket?.emit('message', { data: '2' });
        activeSocket?.emit('message', {
          data: `4217${JSON.stringify([
            'events',
            {
              chat_id: chatId,
              message_id: msgId,
              data: { type: 'confirmation', data: { name: 'search' } },
            },
          ])}`,
        });
        activeSocket?.emit('message', {
          data: `42${JSON.stringify([
            'events',
            {
              chat_id: chatId,
              message_id: msgId,
              data: {
                type: 'chat:completion',
                data: { choices: [{ delta: { content: 'Hello ' } }] },
              },
            },
          ])}`,
        });
        activeSocket?.emit('message', {
          data: `42${JSON.stringify([
            'events',
            {
              chat_id: chatId,
              message_id: msgId,
              data: {
                type: 'chat:completion',
                data: {
                  choices: [{ delta: { content: 'temp!' } }],
                  usage: { total_tokens: 12 },
                  done: true,
                },
              },
            },
          ])}`,
        });
      });

      return new Response(JSON.stringify({ status: true, task_ids: ['t1'] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };

    const client = new OpenWebUIClient({
      url: 'http://localhost:3000',
      token: 'jwt-secret',
      fetchImpl: mockFetch,
      webSocketImpl: MockWebSocket,
    });

    const patches: Array<Partial<ChatMessageNode>> = [];
    const result = await client.runTemporaryChatCompletion(
      {
        model: 'gpt-5',
        messages: [{ role: 'user', content: 'Hi' }],
        id: 'assistant-1',
        params: { tool_approval_mode: 'full' },
        background_tasks: { title_generation: true },
      },
      {
        onNodeUpdate: (node) => patches.push(node),
      },
    );

    assert.equal(result.mode, 'socket');
    assert.match(result.chatId ?? '', /^temporary:sio-temp-1:/);
    assert.equal(seenRequests.length, 1);
    assert.equal(seenRequests[0]?.body.chat_id, result.chatId);
    assert.equal(seenRequests[0]?.body.session_id, 'sio-temp-1');
    assert.equal(seenRequests[0]?.body.background_tasks, undefined);
    assert.equal(result.mode === 'socket' ? result.node.content : '', 'Hello temp!');
    assert.deepEqual(result.mode === 'socket' ? result.node.usage : undefined, {
      total_tokens: 12,
    });
    assert.ok(sockets[0]?.sent.includes('3'));
    assert.ok(sockets[0]?.sent.includes('4317[true]'));
    assert.ok(patches.length >= 2);
  });

  it('retries once with a fresh temporary chat ID on 404 when reusing an expired temp ID', async () => {
    let activeSocket: FakeSocket | undefined;
    const seenChatIds: string[] = [];

    class MockWebSocket extends FakeSocket {
      constructor(url: string) {
        super(url);
        activeSocket = this;
        queueMicrotask(() => this.emit('message', { data: '0{"sid":"eio-2"}' }));
      }
      override send(data: string): void {
        super.send(data);
        if (data.startsWith('40')) {
          queueMicrotask(() => this.emit('message', { data: '40{"sid":"sio-2"}' }));
        }
      }
    }

    const mockFetch: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      const chatId = String(body.chat_id);
      seenChatIds.push(chatId);
      if (seenChatIds.length === 1) {
        return new Response(JSON.stringify({ detail: 'Temporary chat expired' }), {
          status: 404,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      queueMicrotask(() => {
        activeSocket?.emit('message', {
          data: `42${JSON.stringify([
            'events',
            {
              chat_id: chatId,
              message_id: String(body.id),
              data: {
                type: 'response:completion',
                data: { type: 'response.output_text.delta', item_id: 'm1', delta: 'Recovered' },
              },
            },
          ])}`,
        });
        activeSocket?.emit('message', {
          data: `42${JSON.stringify([
            'events',
            {
              chat_id: chatId,
              message_id: String(body.id),
              data: { type: 'response:completion', data: { type: 'response.completed' } },
            },
          ])}`,
        });
      });

      return new Response(JSON.stringify({ status: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };

    const client = new OpenWebUIClient({
      url: 'http://localhost:3000',
      token: 'jwt-secret',
      fetchImpl: mockFetch,
      webSocketImpl: MockWebSocket,
    });

    const result = await client.runTemporaryChatCompletion(
      { model: 'gpt-5', messages: [{ role: 'user', content: 'Hi' }], id: 'a2' },
      { chatId: 'temporary:old-sid:old-uuid' },
    );

    assert.equal(seenChatIds.length, 2);
    assert.equal(seenChatIds[0], 'temporary:old-sid:old-uuid');
    assert.match(seenChatIds[1]!, /^temporary:sio-2:/);
    assert.equal(result.mode, 'socket');
    assert.equal(result.chatId, seenChatIds[1]);
    assert.equal(
      result.mode === 'socket' ? result.node.output?.[0]?.content?.[0]?.text : undefined,
      'Recovered',
    );
  });

  it('falls back to stateless SSE omitting chat_id and session_id when Socket.IO fails', async () => {
    const seenBodies: Array<Record<string, unknown>> = [];

    class FailingWebSocket extends FakeSocket {
      constructor(url: string) {
        super(url);
        queueMicrotask(() => this.emit('error', {}));
      }
    }

    const sseBody = new ReadableStream<Uint8Array>({
      start(controller) {
        const encoder = new TextEncoder();
        controller.enqueue(
          encoder.encode('data: {"choices":[{"delta":{"content":"SSE fallback"}}]}\n\n'),
        );
        controller.enqueue(encoder.encode('data: [DONE]\n\n'));
        controller.close();
      },
    });

    const mockFetch: typeof fetch = async (_input, init) => {
      seenBodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
      return new Response(sseBody, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      });
    };

    const client = new OpenWebUIClient({
      url: 'http://localhost:3000',
      token: 'jwt-secret',
      fetchImpl: mockFetch,
      webSocketImpl: FailingWebSocket,
    });

    let streamed = '';
    const result = await client.runTemporaryChatCompletion(
      {
        model: 'gpt-5',
        messages: [{ role: 'user', content: 'Hi' }],
        id: 'a3',
        chat_id: 'should-strip',
        session_id: 'should-strip',
        background_tasks: { title_generation: true },
      },
      {
        onStreamEvent: (evt) => {
          if (evt.type === 'delta') streamed += evt.content;
        },
      },
    );

    assert.equal(result.mode, 'sse');
    assert.equal(streamed, 'SSE fallback');
    assert.equal(seenBodies[0]?.chat_id, undefined);
    assert.equal(seenBodies[0]?.id, undefined);
    assert.equal(seenBodies[0]?.session_id, undefined);
    assert.equal(seenBodies[0]?.background_tasks, undefined);
  });
});

const jsonResponse = (value: unknown) => new Response(JSON.stringify(value), {
  headers: { 'Content-Type': 'application/json' },
});

function unfinishedChat(output: unknown[] = [], done = false) {
  return {
    id: 'chat-1',
    chat: {
      history: {
        currentId: 'a1',
        messages: { a1: { id: 'a1', role: 'assistant', content: '', done, output } },
      },
    },
  };
}

const persistedPayload = { model: 'm', messages: [], chat_id: 'chat-1', id: 'a1' };

describe('OpenWebUIClient completion failures and interactions', () => {
  it('reports failed task polling instead of accepting an unfinished response', async () => {
    const client = new OpenWebUIClient({
      url: 'http://localhost',
      fetchImpl: async (input) => {
        if (String(input).endsWith('/completions')) return jsonResponse({ status: true });
        if (String(input).includes('/api/tasks/')) return new Response('Unavailable', { status: 503 });
        return jsonResponse(unfinishedChat());
      },
    });
    await assert.rejects(client.runPersistedChatCompletion(persistedPayload), /503/);
  });

  it('reports a stopped task whose assistant response remains unfinished', async () => {
    const client = new OpenWebUIClient({
      url: 'http://localhost',
      fetchImpl: async (input) => {
        if (String(input).endsWith('/completions')) return jsonResponse({ status: true });
        if (String(input).includes('/api/tasks/')) return jsonResponse({ task_ids: [] });
        return jsonResponse(unfinishedChat());
      },
    });
    await assert.rejects(client.runPersistedChatCompletion(persistedPayload, { pollIntervalMs: 1 }), /stopped before/);
  });

  it('resolves persisted approvals and questions using their server call IDs', async () => {
    const requests: ToolInteractionRequest[] = [];
    const resolutions: unknown[] = [];
    const pending = [
      { type: 'function_call', call_id: 'approval', name: 'write_file', arguments: '{"path":"report.txt"}', status: 'requires_approval' },
      { type: 'function_call', call_id: 'question', name: 'ask_user', arguments: '{"questions":[{"id":"destination","question":"Where?"}]}', status: 'pending' },
    ];
    const client = new OpenWebUIClient({
      url: 'http://localhost',
      fetchImpl: async (input, init) => {
        const url = String(input);
        if (url.endsWith('/completions')) return jsonResponse({ status: true });
        if (url.endsWith('/resolve')) { resolutions.push(JSON.parse(String(init?.body))); return jsonResponse({}); }
        if (url.includes('/api/tasks/')) return jsonResponse({ task_ids: [] });
        return jsonResponse(unfinishedChat(resolutions.length < 2 ? pending : [], resolutions.length === 2));
      },
    });
    await client.runPersistedChatCompletion(persistedPayload, {
      pollIntervalMs: 1,
      onToolCall: async (request) => {
        requests.push(request);
        return request.kind === 'approval' ? { action: 'approve' } : { action: 'answer', answers: { destination: 'local' } };
      },
    });
    assert.deepEqual(requests.map(({ id, kind, arguments: args }) => ({ id, kind, args })), [
      { id: 'approval', kind: 'approval', args: { path: 'report.txt' } },
      { id: 'question', kind: 'question', args: { questions: [{ id: 'destination', question: 'Where?' }] } },
    ]);
    assert.deepEqual(resolutions, [
      { call_id: 'approval', action: 'approve' },
      { call_id: 'question', action: 'answer', answers: { destination: 'local' } },
    ]);
  });

  it('cancels a pending tool question without sending an answer or fetching a final chat', async () => {
    const controller = new AbortController();
    let chatReads = 0;
    let resolutions = 0;
    const client = new OpenWebUIClient({
      url: 'http://localhost',
      fetchImpl: async (input) => {
        const url = String(input);
        if (url.endsWith('/completions')) return jsonResponse({ status: true });
        if (url.includes('/api/tasks/')) return jsonResponse({ task_ids: [] });
        if (url.endsWith('/resolve')) resolutions++;
        chatReads++;
        return jsonResponse(unfinishedChat([{ type: 'function_call', name: 'ask_user', call_id: 'question', status: 'pending', arguments: '{"questions":[{"id":"q","question":"Continue?"}]}' }]));
      },
    });
    await assert.rejects(client.runPersistedChatCompletion(persistedPayload, {
      signal: controller.signal,
      onToolCall: async () => { controller.abort(); return new Promise(() => {}); },
    }), { name: 'AbortError' });
    assert.equal(chatReads, 1);
    assert.equal(resolutions, 0);
  });

  it('surfaces tool questions when no interaction callback is available', async () => {
    const client = new OpenWebUIClient({
      url: 'http://localhost',
      fetchImpl: async (input) => {
        const url = String(input);
        if (url.endsWith('/completions')) return jsonResponse({ status: true });
        if (url.includes('/api/tasks/')) return jsonResponse({ task_ids: [] });
        return jsonResponse(unfinishedChat([{ type: 'function_call', name: 'ask_user', call_id: 'q', status: 'pending' }]));
      },
    });
    await assert.rejects(client.runPersistedChatCompletion(persistedPayload), /requires an answer.*interactive client/);
  });

  it('preserves citations in a nonstreaming JSON completion response', async () => {
    const sources = [{ source: { name: 'reference' } }];
    const client = new OpenWebUIClient({
      url: 'http://localhost',
      fetchImpl: async () => jsonResponse({ choices: [{ message: { content: 'Answer' } }], sources }),
    });
    const events: StreamEvent[] = [];
    for await (const event of client.streamChatCompletion({ model: 'm', messages: [] })) events.push(event);
    assert.ok(events.some((event) => event.type === 'sources' && event.sources[0]?.source?.name === 'reference'));
  });

  it('rejects an early socket failure while the completion POST is pending', async () => {
    let socket: FakeSocket;
    class EarlyCloseSocket extends FakeSocket {
      constructor(url: string) {
        super(url);
        socket = this;
        queueMicrotask(() => this.emit('message', { data: '0{}' }));
      }
      override send(data: string) {
        super.send(data);
        if (data.startsWith('40')) queueMicrotask(() => this.emit('message', { data: '40{"sid":"sio"}' }));
      }
    }
    const client = new OpenWebUIClient({
      url: 'http://localhost', token: 'token', webSocketImpl: EarlyCloseSocket,
      fetchImpl: async () => {
        queueMicrotask(() => socket.emit('close', {}));
        return new Promise(() => {});
      },
    });
    await assert.rejects(client.runTemporaryChatCompletion({ model: 'm', messages: [], id: 'a1' }), /socket closed/);
  });

  it('answers temporary socket questions with the expected callback payload', async () => {
    let socket: FakeSocket;
    let chatId = '';
    class QuestionSocket extends FakeSocket {
      constructor(url: string) {
        super(url);
        socket = this;
        queueMicrotask(() => this.emit('message', { data: '0{}' }));
      }
      override send(data: string) {
        super.send(data);
        if (data.startsWith('40')) queueMicrotask(() => this.emit('message', { data: '40{"sid":"sio"}' }));
        if (data.startsWith('437')) queueMicrotask(() => this.emit('message', {
          data: `42${JSON.stringify(['events', { chat_id: chatId, message_id: 'a1', data: { type: 'chat:completion', data: { done: true, content: 'Answered' } } }])}`,
        }));
      }
    }
    const client = new OpenWebUIClient({
      url: 'http://localhost', token: 'token', webSocketImpl: QuestionSocket,
      fetchImpl: async (_input, init) => {
        chatId = JSON.parse(String(init?.body)).chat_id;
        queueMicrotask(() => socket.emit('message', {
          data: `427${JSON.stringify(['events', { chat_id: chatId, message_id: 'a1', data: { type: 'request:user_input', data: { questions: [{ id: 'destination', question: 'Where?' }] } } }])}`,
        }));
        return jsonResponse({ status: true });
      },
    });
    const result = await client.runTemporaryChatCompletion({ model: 'm', messages: [], id: 'a1' }, {
      onToolCall: async (request) => {
        assert.equal(request.kind, 'question');
        assert.equal(request.questions?.[0]?.id, 'destination');
        return { action: 'answer', answers: { destination: 'local' } };
      },
    });
    assert.ok(socket!.sent.includes('437[{"status":"answered","answers":{"destination":"local"}}]'));
    assert.equal(result.mode, 'socket');
  });
});
