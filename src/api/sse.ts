import type { ChatSource, ChatStatusEvent, StreamEvent, TokenUsage } from './types.js';

interface RawSsePayload {
  error?: { message?: string; detail?: string } | string;
  detail?: string;
  selected_model_id?: string;
  usage?: TokenUsage;
  sources?: ChatSource[];
  citations?: ChatSource[];
  status?: ChatStatusEvent;
  done?: boolean;
  choices?: Array<{
    delta?: {
      content?: string | null;
      reasoning_content?: string | null;
      reasoning?: string | null;
    };
    message?: {
      content?: string | null;
      reasoning_content?: string | null;
    };
    finish_reason?: string | null;
  }>;
}

export function parseSseDataPayload(rawData: string): StreamEvent[] {
  const trimmed = rawData.trim();
  if (!trimmed) {
    return [];
  }
  if (trimmed === '[DONE]') {
    return [{ type: 'done' }];
  }

  let parsed: RawSsePayload;
  try {
    parsed = JSON.parse(trimmed) as RawSsePayload;
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== 'object') {
    return [];
  }

  const events: StreamEvent[] = [];

  if (parsed.error) {
    const message =
      typeof parsed.error === 'string'
        ? parsed.error
        : parsed.error.message ?? parsed.error.detail ?? 'Stream error';
    events.push({ type: 'error', message });
    return events;
  }

  if (parsed.selected_model_id) {
    events.push({ type: 'selected_model', modelId: parsed.selected_model_id });
  }

  if (parsed.status) {
    events.push({ type: 'status', status: parsed.status });
  }

  const sources = parsed.sources ?? parsed.citations;
  if (Array.isArray(sources) && sources.length > 0) {
    events.push({ type: 'sources', sources });
  }

  if (parsed.usage) {
    events.push({ type: 'usage', usage: parsed.usage });
  }

  const choice = parsed.choices?.[0];
  if (choice) {
    const reasoning =
      choice.delta?.reasoning_content ??
      choice.delta?.reasoning ??
      choice.message?.reasoning_content;
    if (typeof reasoning === 'string' && reasoning.length > 0) {
      events.push({ type: 'reasoning', content: reasoning });
    }

    const content = choice.delta?.content ?? choice.message?.content;
    if (typeof content === 'string' && content.length > 0) {
      events.push({ type: 'delta', content });
    }
  }

  const finishReason = choice?.finish_reason;
  if (finishReason === 'error') {
    events.push({ type: 'error', message: 'Generation failed on the server.' });
  } else if (parsed.done === true || (typeof finishReason === 'string' && finishReason.length > 0)) {
    events.push({ type: 'done' });
  }

  return events;
}

export async function* parseSseStream(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<StreamEvent, void, unknown> {
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let terminated = false;

  try {
    while (true) {
      const { value, done } = await reader.read();
      buffer += done ? `${decoder.decode()}\n\n` : decoder.decode(value, { stream: true });
      buffer = buffer.replace(/\r\n/g, '\n');

      let boundaryIndex = buffer.indexOf('\n\n');
      while (boundaryIndex !== -1) {
        const frame = buffer.slice(0, boundaryIndex);
        buffer = buffer.slice(boundaryIndex + 2);

        const dataLines: string[] = [];
        for (const line of frame.split('\n')) {
          if (line.startsWith('data:')) {
            dataLines.push(line.slice(5).trimStart());
          }
        }
        if (dataLines.length > 0) {
          const events = parseSseDataPayload(dataLines.join('\n'));
          for (const evt of events) {
            if (evt.type === 'done' && terminated) continue;
            if (evt.type === 'done' || evt.type === 'error') terminated = true;
            yield evt;
          }
        }
        boundaryIndex = buffer.indexOf('\n\n');
      }
      if (done) break;
    }

    if (!terminated) {
      throw new Error('Response stream ended before completion. Retry the request.');
    }
  } finally {
    reader.releaseLock();
  }
}
