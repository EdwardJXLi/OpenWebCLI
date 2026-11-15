import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { OpenWebUIClient } from '../src/api/client.js';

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
