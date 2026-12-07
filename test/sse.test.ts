import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseSseDataPayload, parseSseStream } from '../src/api/sse.js';
import type { StreamEvent } from '../src/api/types.js';

describe('SSE parser', () => {
  it('parses delta, reasoning, sources, usage, and [DONE]', () => {
    assert.deepEqual(
      parseSseDataPayload('{"choices":[{"delta":{"reasoning_content":"Think"}}]}'),
      [{ type: 'reasoning', content: 'Think' }],
    );
    assert.deepEqual(
      parseSseDataPayload('{"choices":[{"delta":{"content":"Hello"}}]}'),
      [{ type: 'delta', content: 'Hello' }],
    );
    assert.deepEqual(
      parseSseDataPayload('{"usage":{"prompt_tokens":10,"completion_tokens":5}}'),
      [{ type: 'usage', usage: { prompt_tokens: 10, completion_tokens: 5 } }],
    );
    assert.deepEqual(parseSseDataPayload('[DONE]'), [{ type: 'done' }]);
  });

  it('streams chunks split across UTF-8 and frame boundaries', async () => {
    const encoder = new TextEncoder();
    const payload =
      'data: {"choices":[{"delta":{"content":"Hi "}}]}\n\n' +
      'data: {"choices":[{"delta":{"content":"world"}}]}\n\n' +
      'data: [DONE]\n\n';
    const bytes = encoder.encode(payload);
    const mid = Math.floor(bytes.length / 2);

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.slice(0, mid));
        controller.enqueue(bytes.slice(mid));
        controller.close();
      },
    });

    const events: StreamEvent[] = [];
    for await (const evt of parseSseStream(stream)) {
      events.push(evt);
    }

    assert.deepEqual(events, [
      { type: 'delta', content: 'Hi ' },
      { type: 'delta', content: 'world' },
      { type: 'done' },
    ]);
  });

  it('preserves events when CRLF delimiters are split between chunks', async () => {
    const chunks = [
      'data: {"choices":[{"delta":{"content":"first"}}]}\r',
      '\n\r',
      '\ndata: {"choices":[{"delta":{"content":"second"}}]}\r\n\r\ndata: [DONE]\r\n\r\n',
    ];
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
        controller.close();
      },
    });
    const events: StreamEvent[] = [];
    for await (const event of parseSseStream(stream)) events.push(event);
    assert.deepEqual(events, [
      { type: 'delta', content: 'first' },
      { type: 'delta', content: 'second' },
      { type: 'done' },
    ]);
  });

  it('accepts a provider finish reason or a done flag and emits completion once', async () => {
    const reason = 'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n';
    const usage = 'data: {"usage":{"prompt_tokens":3,"completion_tokens":1}}\n\n';
    assert.deepEqual(await Array.fromAsync(parseSseStream(new Response(reason + usage).body!)), [
      { type: 'done' },
      { type: 'usage', usage: { prompt_tokens: 3, completion_tokens: 1 } },
    ]);
    for (const trailer of ['data: {"done":true}', reason + 'data: [DONE]']) {
      assert.deepEqual(await Array.fromAsync(parseSseStream(new Response(trailer).body!)), [{ type: 'done' }]);
    }
  });

  it('preserves a provider error without reporting successful completion', async () => {
    const body = new Response('data: {"error":{"message":"Provider disconnected"}}\n\n').body!;
    assert.deepEqual(await Array.fromAsync(parseSseStream(body)), [
      { type: 'error', message: 'Provider disconnected' },
    ]);
  });
});
