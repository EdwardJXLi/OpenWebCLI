import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  appendUserAndAssistant,
  applyResponseStreamEvent,
  createEditedUserBranch,
  createEmptyChat,
  createRegenerateBranch,
  getActiveBranch,
  getMessageAttachments,
  getMessageReasoning,
  getMessageText,
  getMessageToolCalls,
  isImageAttachment,
  getSiblingsInfo,
  switchBranch,
  toCompletionMessages,
  updateMessageNode,
} from '../src/api/chatTree.js';
import type { ChatAttachment } from '../src/api/types.js';

describe('chatTree helpers', () => {
  it('identifies image attachments by type, MIME metadata, and filename', () => {
    const cases: Array<[ChatAttachment, boolean]> = [
      [{ type: 'image', id: 'pasted' }, true],
      [{ type: 'file', id: 'uploaded', name: 'Screenshot', file: { meta: { content_type: 'image/png' } } }, true],
      [{ type: 'file', id: 'legacy', name: 'Screenshot.PNG' }, true],
      [{ type: 'file', id: 'binary', name: 'Screenshot.png', file: { meta: { content_type: 'application/octet-stream' } } }, true],
      [{ type: 'file', id: 'document', name: 'notes.pdf' }, false],
      [{ type: 'collection', id: 'knowledge', name: 'screenshots.png' }, false],
      [{ type: 'file', id: 'document', name: 'notes.png', file: { meta: { content_type: 'text/plain' } } }, false],
    ];
    for (const [attachment, expected] of cases) {
      assert.equal(isImageAttachment(attachment), expected, attachment.id);
    }
  });

  it('appends turns, updates assistant response, and converts to completion messages', () => {
    let chat = createEmptyChat({ model: 'qwen3:8b', system: 'Be concise.' });

    const turn1 = appendUserAndAssistant(chat, 'Hi', 'qwen3:8b', {
      userMessageId: 'u1',
      assistantMessageId: 'a1',
    });
    chat = updateMessageNode(turn1.chat, 'a1', { content: 'Hello!', done: true });

    const turn2 = appendUserAndAssistant(chat, 'Next?', 'qwen3:8b', {
      userMessageId: 'u2',
      assistantMessageId: 'a2',
    });
    chat = turn2.chat;

    const branch = getActiveBranch(chat);
    assert.deepEqual(
      branch.map((m) => m.id),
      ['u1', 'a1', 'u2', 'a2'],
    );

    const completionMsgs = toCompletionMessages(branch, chat.system);
    assert.deepEqual(completionMsgs, [
      { role: 'system', content: 'Be concise.' },
      { role: 'user', content: 'Hi' },
      { role: 'assistant', content: 'Hello!' },
      { role: 'user', content: 'Next?' },
    ]);
  });

  it('supports regenerating and switching sibling branches', () => {
    let chat = createEmptyChat({ model: 'llama3.2' });
    const turn1 = appendUserAndAssistant(chat, 'Question', 'llama3.2', {
      userMessageId: 'u1',
      assistantMessageId: 'a1',
    });
    chat = updateMessageNode(turn1.chat, 'a1', { content: 'Answer 1', done: true });

    const regen = createRegenerateBranch(chat, 'a1', 'llama3.2');
    chat = updateMessageNode(regen.chat, regen.assistantMessageId, {
      content: 'Answer 2',
      done: true,
    });

    const siblings = getSiblingsInfo(chat, regen.assistantMessageId);
    assert.equal(siblings.total, 2);
    assert.equal(siblings.index, 1);

    chat = switchBranch(chat, regen.assistantMessageId, 'prev');
    assert.equal(chat.history.currentId, 'a1');
    assert.equal(getActiveBranch(chat).at(-1)?.content, 'Answer 1');

    const edited = createEditedUserBranch(chat, 'u1', 'Edited question', 'llama3.2');
    assert.equal(getSiblingsInfo(edited.chat, edited.userMessageId).total, 2);
  });

  it('keeps images on their user turn when converting history and regenerating', () => {
    const image = { type: 'image' as const, id: 'image', url: 'data:image/png;base64,example', name: 'image.png' };
    const turn = appendUserAndAssistant(createEmptyChat(), 'Describe this', 'vision', {
      files: [image, { type: 'collection', id: 'knowledge' }],
    });
    const answered = updateMessageNode(turn.chat, turn.assistantMessageId, { content: 'Description', done: true });
    const next = appendUserAndAssistant(answered, 'Follow-up', 'vision');
    assert.deepEqual(toCompletionMessages(getActiveBranch(next.chat)), [
      { role: 'user', content: [
        { type: 'text', text: 'Describe this' },
        { type: 'image_url', image_url: { url: image.url } },
      ] },
      { role: 'assistant', content: 'Description' },
      { role: 'user', content: 'Follow-up' },
    ]);
    const regenerated = createRegenerateBranch(answered, turn.assistantMessageId, 'vision');
    assert.deepEqual(toCompletionMessages(getActiveBranch(regenerated.chat))[0], {
      role: 'user', content: [
        { type: 'text', text: 'Describe this' },
        { type: 'image_url', image_url: { url: image.url } },
      ],
    });
  });

  it('extracts structured output text, reasoning, and tool calls', () => {
    const node = {
      id: 'a1',
      parentId: 'u1',
      childrenIds: [],
      role: 'assistant' as const,
      content: '',
      timestamp: 1,
      output: [
        { type: 'reasoning', summary: [{ type: 'summary_text', text: 'Checking tool' }] },
        {
          type: 'function_call',
          call_id: 'c1',
          name: 'search_web',
          status: 'completed',
          arguments: { query: 'weather' },
        },
        { type: 'function_call_output', call_id: 'c1', output: [{ type: 'input_text', text: 'ok' }] },
        {
          type: 'function_call',
          call_id: 'c2',
          name: 'search_web',
          status: 'pending',
          arguments: '{"query":"news"}',
        },
        { type: 'message', content: [{ type: 'output_text', text: 'Final answer' }] },
      ],
    };

    assert.equal(getMessageText(node), 'Final answer');
    assert.equal(getMessageReasoning(node), 'Checking tool');
    assert.deepEqual(getMessageToolCalls(node), [
      {
        name: 'search_web',
        status: 'completed',
        input: '{\n  "query": "weather"\n}',
        output: 'ok',
      },
      {
        name: 'search_web',
        status: 'pending',
        input: '{\n  "query": "news"\n}',
      },
    ]);
  });

  it('extracts generated images from base64 response results using their encoded format', () => {
    for (const [format, signature] of [
      ['png', '89504e470d0a1a0a'], ['jpeg', 'ffd8ffe000104a4649460001'],
      ['webp', '524946460000000057454250'], ['gif', '474946383961'],
    ]) {
      const result = Buffer.from(signature!, 'hex').toString('base64');
      const output = [{ type: 'image_generation_call', id: 'ig_1', status: 'completed', result }];
      const images = getMessageAttachments({ output });
      assert.deepEqual(images, [{
        type: 'image', id: 'ig_1', name: `image-1.${format === 'jpeg' ? 'jpg' : format}`,
        url: `data:image/${format};base64,${result}`,
      }]);
      assert.equal(output[0]!.result, result);
    }
  });

  it('makes an image-only response previewable when generation finishes streaming', () => {
    const result = Buffer.from('ffd8ffe000104a4649460001', 'hex').toString('base64');
    let output = applyResponseStreamEvent(undefined, {
      type: 'response.output_item.added', output_index: 0,
      item: { type: 'image_generation_call', id: 'ig_1', status: 'in_progress', result: null },
    });
    assert.deepEqual(getMessageAttachments({ output }), []);
    output = applyResponseStreamEvent(output, {
      type: 'response.output_item.done', output_index: 0,
      item: { type: 'image_generation_call', id: 'ig_1', status: 'completed', result },
    });
    assert.equal(getMessageAttachments({ output })[0]?.url, `data:image/jpeg;base64,${result}`);
  });

  it('applies Responses API stream events into OutputItem arrays', () => {
    let output = applyResponseStreamEvent(undefined, {
      type: 'response.output_item.added',
      output_index: 0,
      item: { id: 'rs_1', type: 'reasoning', summary: [] },
    });
    output = applyResponseStreamEvent(output, {
      type: 'response.reasoning_summary_text.delta',
      item_id: 'rs_1',
      summary_index: 0,
      delta: 'Thinking...',
    });
    output = applyResponseStreamEvent(output, {
      type: 'response.output_item.added',
      output_index: 1,
      item: { id: 'fc_1', type: 'function_call', call_id: 'call_1', name: 'lookup', arguments: '' },
    });
    output = applyResponseStreamEvent(output, {
      type: 'response.function_call_arguments.delta',
      item_id: 'fc_1',
      delta: '{"q":"owui"}',
    });
    output = applyResponseStreamEvent(output, {
      type: 'response.output_item.done',
      output_index: 1,
      item: { id: 'fc_1', type: 'function_call', call_id: 'call_1', name: 'lookup', status: 'completed', arguments: '{"q":"owui"}' },
    });
    output = applyResponseStreamEvent(output, {
      type: 'response.output_text.delta',
      item_id: 'msg_1',
      delta: 'Hello ',
    });
    output = applyResponseStreamEvent(output, {
      type: 'response.output_text.delta',
      item_id: 'msg_1',
      delta: 'world!',
    });

    const node = { content: '', output };
    assert.equal(getMessageReasoning(node), 'Thinking...');
    assert.equal(getMessageText(node), 'Hello world!');
    assert.deepEqual(getMessageToolCalls(node), [
      {
        name: 'lookup',
        status: 'completed',
        input: '{\n  "q": "owui"\n}',
      },
    ]);
  });
});
