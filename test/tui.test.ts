import { it, mock } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { setTimeout as delay } from 'node:timers/promises';
import { stripVTControlCharacters } from 'node:util';
import { Text } from 'ink';
import { marked } from 'marked';
import { FeaturesToolsModal } from '../src/tui/components/modals/FeaturesToolsModal.js';
import { RagModal } from '../src/tui/components/modals/RagModal.js';
import { ChatView } from '../src/tui/components/ChatView.js';
import { appendUserAndAssistant, createEmptyChat, createRegenerateBranch, getActiveBranch } from '../src/api/chatTree.js';
import { OpenWebUIClient } from '../src/api/client.js';
import type { ChatAttachment, FileItem, KnowledgeItem } from '../src/api/types.js';
import { mouseEmitter } from '../src/tui/utils/mouse.js';
import { renderTerminal } from './terminal.js';
import { clipboardPng, withClipboardHelpers, writeClipboardHelper } from './clipboard.js';

it('keeps a long message edit bounded while resizing and preserves every line when saved', async () => {
  const content = Array.from({ length: 12 }, (_, index) => `Line ${index + 1}`).join('\n');
  const turn = appendUserAndAssistant(createEmptyChat(), content, 'model');
  let edited: string | undefined;
  const props = {
    chatKey: 'multiline-edit', chat: turn.chat, messages: getActiveBranch(turn.chat),
    isStreaming: false, focused: true, width: 60, height: 12,
    onEditUserMessage: (_id: string, content: string) => { edited = content; },
    onRegenerateMessage: () => {}, onSwitchBranch: () => {}, onCopyMessage: () => {},
  };
  const terminal = await renderTerminal(React.createElement(ChatView, props), 60, 18);
  const frame = (width: number) => {
    const output = stripVTControlCharacters(terminal.output());
    const border = `┌${'─'.repeat(width - 2)}┐`;
    return output.slice(output.lastIndexOf(border)).trimEnd().split('\n');
  };
  try {
    await terminal.input('\x1b[H');
    await terminal.input('e');
    assert.ok(terminal.output().includes('Edit:'));
    await terminal.rerender(React.createElement(ChatView, { ...props, width: 44, height: 8 }));
    const lines = frame(44);
    assert.ok(lines.length <= 8, JSON.stringify(lines));
    assert.ok(lines.some(line => line.includes('Line 12')));
    await terminal.input('\r');
    assert.equal(edited, content);
  } finally { terminal.close(); }
});

it('reuses unchanged markdown during navigation and streaming, and refreshes it after resizing', async () => {
  const turn = appendUserAndAssistant(createEmptyChat(), 'Question', 'model');
  turn.chat.history.messages[turn.assistantMessageId]!.content = '**First answer**';
  const props = {
    chatKey: 'markdown-cache', chat: turn.chat, messages: getActiveBranch(turn.chat),
    isStreaming: false, focused: true, width: 80, height: 20,
    onEditUserMessage: () => {}, onRegenerateMessage: () => {},
    onSwitchBranch: () => {}, onCopyMessage: () => {},
  };
  const lexer = mock.method(marked, 'lexer');
  const terminal = await renderTerminal(React.createElement(ChatView, props));
  try {
    assert.equal(lexer.mock.callCount(), 2);
    await terminal.input('\x1b[A');
    await terminal.rerender(React.createElement(ChatView, { ...props, focused: false }));
    assert.equal(lexer.mock.callCount(), 2);

    const messages = props.messages.map((message) => message.id === turn.assistantMessageId
      ? { ...message, content: '**Updated answer**' }
      : message);
    terminal.clearOutput();
    await terminal.rerender(React.createElement(ChatView, { ...props, messages, isStreaming: true }));
    assert.equal(lexer.mock.callCount(), 3);
    assert.ok(stripVTControlCharacters(terminal.output()).includes('Updated answer'));

    await terminal.rerender(React.createElement(ChatView, { ...props, messages, width: 50 }));
    assert.equal(lexer.mock.callCount(), 5);
  } finally {
    terminal.close();
    lexer.mock.restore();
  }
});

it('copies only the clicked block contents after resizing and leaves dragging available', async () => {
  const contents = ['  日本 **literal**  \n\n' + 'long content '.repeat(5), '# Markdown\n\n- item'];
  const turn = appendUserAndAssistant(createEmptyChat(), 'Question', 'model');
  const messages = getActiveBranch(turn.chat);
  messages[1]!.content = contents.map((content, i) => `\`\`\`${i ? 'markdown' : 'text'}\n${content}\n\`\`\``).join('\n\n');
  const copied: string[] = [];
  const props = {
    chatKey: 'copy-blocks', chat: turn.chat, messages: [messages[1]!],
    isStreaming: false, focused: false, originX: 4, originY: 3, width: 76, height: 24,
    onEditUserMessage: () => {}, onRegenerateMessage: () => {}, onSwitchBranch: () => {},
    onCopyMessage: (text: string) => { copied.push(text); },
  };
  const terminal = await renderTerminal(React.createElement(ChatView, props));
  const click = async (x: number, y: number) => {
    for (const action of ['press', 'release'] as const) {
      mouseEmitter.emit('mouse', { action, button: 0, x, y });
      await terminal.flush();
    }
  };
  try {
    for (const width of [76, 40]) {
      terminal.clearOutput();
      await terminal.rerender(React.createElement(ChatView, { ...props, width }));
      const rows = terminal.output().split('\n');
      const buttons = rows.flatMap((line, row) => {
        const col = line.indexOf('[COPY]');
        return col >= 0 ? [{ x: col + props.originX, y: row + props.originY }] : [];
      }).slice(0, 2);
      assert.equal(buttons.length, 2);
      for (const button of buttons) {
        const before = copied.length;
        await click(button.x - 1, button.y);
        assert.equal(copied.length, before);
        mouseEmitter.emit('mouse', { action: 'motion', button: 3, ...button });
        await terminal.flush();
        await click(button.x, button.y);
        assert.equal(copied.length, before + 1);
      }
      assert.deepEqual(copied.slice(-2), contents);
      const button = buttons[0]!;
      const before = copied.length;
      mouseEmitter.emit('mouse', { action: 'press', button: 0, ...button });
      mouseEmitter.emit('mouse', { action: 'motion', button: 0, x: button.x + 2, y: button.y });
      mouseEmitter.emit('mouse', { action: 'release', button: 0, x: button.x + 2, y: button.y });
      await terminal.flush();
      assert.equal(copied.length, before);
    }
  } finally {
    terminal.close();
  }
});

it('copies the entire selected message with c and keeps y as an alias', async () => {
  const question = 'Explain **Markdown**.\nInclude code.';
  const answer = Array.from({ length: 12 }, (_, i) => `Line ${i}: **content**`).join('\n');
  const turn = appendUserAndAssistant(createEmptyChat(), question, 'model');
  const messages = getActiveBranch(turn.chat);
  messages[1]!.content = answer;
  const copied: string[] = [];
  const props = {
    chatKey: 'copy-chat', chat: turn.chat, messages,
    isStreaming: false, focused: true, allowArrowScroll: true, width: 80, height: 10,
    onEditUserMessage: () => {}, onRegenerateMessage: () => {}, onSwitchBranch: () => {},
    onCopyMessage: (text: string) => { copied.push(text); },
  };
  const terminal = await renderTerminal(React.createElement(ChatView, props));
  try {
    await terminal.input('c');
    assert.deepEqual(copied, [answer]);
    await terminal.input('\x1b[H');
    await terminal.input('c');
    await terminal.input('y');
    assert.deepEqual(copied, [answer, question, question]);
    await terminal.input('\x03');
    await terminal.rerender(React.createElement(ChatView, { ...props, focused: false }));
    await terminal.input('c');
    assert.deepEqual(copied, [answer, question, question]);
  } finally {
    terminal.close();
  }
});

for (const zellij of [false, true]) {
for (const source of ['paste', 'upload', 'saved upload', 'generation', 'tool', 'response'] as const) {
it(`expands and collapses ${source} images ${zellij ? 'inside Zellij' : 'in Kitty'} while preserving text selection`, { skip: process.platform === 'win32' }, async () => {
  const previousEnv = { TERM: process.env.TERM, TMUX: process.env.TMUX, STY: process.env.STY, ZELLIJ: process.env.ZELLIJ };
  process.env.TERM = 'xterm-kitty';
  delete process.env.TMUX;
  delete process.env.STY;
  if (zellij) process.env.ZELLIJ = '1';
  else delete process.env.ZELLIJ;
  try {
    await withClipboardHelpers(async (directory) => {
      const jpegResult = Buffer.from('ffd8ffe000104a4649460001', 'hex').toString('base64');
      const firstName = source === 'response' ? 'image-1.png' : 'first.png';
      const secondName = source === 'response' ? 'image-2.jpg' : 'second.png';
      await writeClipboardHelper(directory, 'kitten', `
        if (${source === 'response'}) {
          const assert = require('node:assert/strict');
          assert.ok(process.argv.at(-1).endsWith('.jpeg'));
          assert.equal(require('node:fs').readFileSync(process.argv.at(-1)).toString('base64'), '${jpegResult}');
        }
        const id = Number(process.argv.find(arg => arg.startsWith('--image-id=')).split('=')[1]);
        const color = [id >>> 16 & 255, id >>> 8 & 255, id & 255].join(':');
        const escape = String.fromCharCode(27);
        process.stdout.write(escape + '_Ga=T,U=1,s=8,v=64,c=1,r=4,i=' + id + ',q=2,m=0;AAAA' + String.fromCharCode(27, 92));
        for (const row of [0x305, 0x30d, 0x30e, 0x310]) {
          process.stdout.write(escape + '[38:2:' + color + 'm' + '\u{10eeee}' + String.fromCodePoint(row) + '\u0305\u0305' + escape + '[39m\\n');
        }
      `);
      const url = source === 'paste' ? `data:image/png;base64,${clipboardPng.toString('base64')}`
        : '/api/v1/files/generated/content';
      const first: ChatAttachment = { type: 'image', id: 'first', name: 'first.png', url: source === 'paste' ? url : `${url}?image=first` };
      const isUpload = source === 'upload' || source === 'saved upload';
      const uploadId = source === 'saved upload' ? 'b853b1e6-eac4-46ff-98a5-57e410065aa1' : 'second image';
      const uploadUrl = `https://example.invalid/webui/api/v1/files/${encodeURIComponent(uploadId)}/content`;
      const contentType = source === 'upload' ? 'application/octet-stream' : 'image/png';
      const second: ChatAttachment = isUpload
        ? {
            type: 'file', id: uploadId, name: 'second.png',
            url: source === 'saved upload' ? uploadId : undefined,
            file: { meta: { content_type: contentType } },
          }
        : { type: 'image', id: 'second', name: 'second.png', url };
      const files: ChatAttachment[] = [first, { type: 'file', id: 'document', name: 'notes.txt' }, second];
      const isUserAttachment = source === 'paste' || isUpload;
      const turn = appendUserAndAssistant(createEmptyChat(), 'Describe these', 'model', {
        files: isUserAttachment ? files : [],
      });
      const assistant = turn.chat.history.messages[turn.assistantMessageId]!;
      if (source === 'tool') {
        assistant.files = [first];
        assistant.output = [{ type: 'function_call_output', files }];
      }
      if (source === 'response') assistant.output = [
        { type: 'image_generation_call', id: 'ig_1', status: 'completed', result: clipboardPng.toString('base64') },
        { type: 'image_generation_call', id: 'ig_2', status: 'completed', result: jpegResult },
      ];
      const requests: string[] = [];
      const client = new OpenWebUIClient({ url: 'https://example.invalid/webui', token: 'test-token', fetchImpl: async (input, init) => {
        requests.push(String(input));
        assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer test-token');
        if (isUpload && String(input) !== uploadUrl) {
          return new Response('<html></html>', { headers: { 'Content-Type': 'text/html' } });
        }
        return new Response(clipboardPng, { headers: { 'Content-Type': contentType } });
      } });
      const copied: string[] = [];
      const viewProps = {
        chatKey: 'chat', chat: turn.chat, messages: getActiveBranch(turn.chat),
        isStreaming: false, focused: false, originX: 1, originY: 1, width: 80, height: 20,
        loadImage: (url: string, signal: AbortSignal) => client.getImageDataUrl(url, signal),
        onEditUserMessage: () => {}, onRegenerateMessage: () => {},
        onSwitchBranch: () => {}, onCopyMessage: () => {},
        onCopySelection: (text: string) => { copied.push(text); },
      };
      const terminal = await renderTerminal(React.createElement(ChatView, viewProps));
      const attachmentPosition = () => {
        const rows = terminal.output().split('\n').slice(-20);
        const row = rows.findIndex(line => line.includes(secondName));
        assert.ok(row >= 0);
        return { x: rows[row]!.indexOf(secondName) + 1, y: row + 1 };
      };
      const clickAttachment = async () => {
        const position = attachmentPosition();
        for (const action of ['press', 'release'] as const) {
          mouseEmitter.emit('mouse', { action, button: 0, ...position });
          await terminal.flush();
        }
      };
      try {
        assert.deepEqual(requests, []);
        if (source === 'generation') {
          viewProps.messages = viewProps.messages.map(message => message.role === 'assistant' ? { ...message, files } : message);
          terminal.clearOutput();
          await terminal.rerender(React.createElement(ChatView, { ...viewProps, isStreaming: true }));
        }
        const frame = terminal.output().split('\n').slice(-20);
        assert.equal(frame.filter(line => line.includes(firstName)).length, 1);
        if (!isUserAttachment) assert.ok(terminal.output().includes('Generated:'));
        await clickAttachment();
        const imageReady = () => zellij ? terminal.output().includes('\x1b_Ga=p,') : terminal.output().includes('\u{10eeee}');
        for (let attempt = 0; attempt < 100 && !imageReady(); attempt += 1) {
          await delay(10);
          await terminal.flush();
        }
        const currentFrame = terminal.output().split('\n').slice(-20);
        assert.ok(imageReady());
        const expectedRequests = isUpload ? [uploadUrl]
          : source === 'paste' || source === 'response' ? [] : ['https://example.invalid/api/v1/files/generated/content'];
        assert.deepEqual(requests, expectedRequests);
        if (!zellij) assert.ok(currentFrame.some(line => line.includes('\u{10eeee}')));
        assert.ok(currentFrame.some(line => line.includes('Describe these')));
        const imageId = terminal.output().match(/\x1b_Ga=[Tt],[^\x1b]*?i=(\d+)/)?.[1];
        assert.ok(imageId);
        if (zellij && source === 'upload') {
          const messages = viewProps.messages.map(message => message.role === 'assistant'
            ? { ...message, content: Array.from({ length: 16 }, (_, index) => `Answer line ${index}`).join('\n'), done: true }
            : message);
          terminal.clearOutput();
          await terminal.rerender(React.createElement(ChatView, { ...viewProps, messages }));
          const output = terminal.output();
          const deleted = output.indexOf(`\x1b_Ga=d,d=i,i=${imageId},p=1,q=2`);
          assert.ok(deleted >= 0 && deleted < output.indexOf('Answer line'));
          await terminal.rerender(React.createElement(ChatView, { ...viewProps, messages, externalScroll: { seq: 1, delta: 100 } }));
          await terminal.flush();
          terminal.clearOutput();
          await terminal.rerender(React.createElement(ChatView, { ...viewProps, messages, externalScroll: { seq: 2, delta: -6 } }));
          await terminal.flush();
          assert.ok(terminal.output().includes(',y=32,w=8,h=32'));
          assert.ok(terminal.output().includes(`\x1b_Ga=d,d=I,i=${imageId},q=2`));
          assert.ok(terminal.output().includes('\x1b_Ga=t,'));
          await terminal.rerender(React.createElement(ChatView, { ...viewProps, messages, externalScroll: { seq: 3, delta: -100 } }));
          await terminal.flush();
          terminal.clearOutput();
          await terminal.rerender(React.createElement(ChatView, { ...viewProps, messages, externalScroll: { seq: 4, delta: 100 } }));
          await terminal.flush();
          assert.ok(terminal.output().includes(',y=0,w=8,h=64'));
          assert.ok(terminal.output().includes('\x1b_Ga=t,'));
          await terminal.rerender(React.createElement(ChatView, viewProps));
          await terminal.flush();
        }
        await clickAttachment();
        assert.ok(terminal.output().includes(`\x1b_Ga=d,d=I,i=${imageId},q=2`));
        const { x, y } = attachmentPosition();
        mouseEmitter.emit('mouse', { action: 'press', button: 0, x, y });
        mouseEmitter.emit('mouse', { action: 'motion', button: 0, x: x + 5, y });
        mouseEmitter.emit('mouse', { action: 'release', button: 0, x: x + 5, y });
        await terminal.flush();
        assert.equal(copied[0], secondName.slice(0, 6));
      } finally { terminal.close(); }
    });
  } finally {
    for (const [key, value] of Object.entries(previousEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
}
}

it('keeps tools visible and selectable in the standard terminal modal size', async () => {
  const selected: string[] = [];
  const terminal = await renderTerminal(React.createElement(FeaturesToolsModal, {
    features: {}, selectedToolIds: [], selectedModel: { id: 'example-model' },
    tools: [{ id: 't1', name: 'First tool' }, { id: 't2', name: 'Second tool' }],
    onToggleFeature: () => {}, onToggleTool: (id) => { selected.push(id); },
    onCycleFunctionCalling: () => {}, onClose: () => {}, width: 74, height: 18,
  }));
  try {
    for (let i = 0; i < 6; i++) await terminal.input('\x1b[B');
    await terminal.input('\r');
    assert.deepEqual(selected, ['t2']);
    assert.ok(terminal.output().includes('Second tool'));
  } finally {
    terminal.close();
  }
});

it('opens each message link once per occurrence and keeps source navigation separate', async () => {
  const turn = appendUserAndAssistant(createEmptyChat(), 'https://example.com/question', 'model');
  const messages = getActiveBranch(turn.chat);
  messages[1]!.content = [
    '[First](https://example.com/same) and [Second](https://example.com/same)',
    'https://example.com/last [Unsafe](javascript:alert(1))',
  ].join('\n\n');
  messages[1]!.sources = [{ source: { name: 'Source', url: 'https://example.com/source' } }];
  const opened: string[] = [];
  const terminal = await renderTerminal(React.createElement(ChatView, {
    chatKey: 'message-links', chat: turn.chat, messages,
    isStreaming: false, focused: true, originX: 1, originY: 1, width: 80, height: 20,
    onEditUserMessage: () => {}, onRegenerateMessage: () => {}, onSwitchBranch: () => {}, onCopyMessage: () => {},
    onOpenUrl: (url) => { opened.push(url); },
  }));
  const highlightedText = () => [...terminal.output().matchAll(/\x1b\[7m([\s\S]*?)\x1b\[(?:27|0)m/g)]
    .map((match) => stripVTControlCharacters(match[1]!));
  const expectSelected = async (key: string, expected: string) => {
    terminal.clearOutput();
    await terminal.input(key);
    const highlights = highlightedText();
    assert.ok(highlights.includes(expected), JSON.stringify(highlights));
    assert.deepEqual(highlights.filter((text) => /First|Second|example\.com\/same/.test(text)), [expected]);
  };
  try {
    assert.ok(terminal.output().includes('l:links'));
    const rows = stripVTControlCharacters(terminal.output()).split('\n');
    const row = rows.findIndex((line) => line.includes('First (https://example.com/same)'));
    assert.ok(row >= 0);
    mouseEmitter.emit('mouse', { action: 'motion', button: 3, x: rows[row]!.indexOf('First') + 1, y: row + 1 });
    await terminal.flush();
    assert.ok(highlightedText().includes('First'));
    terminal.clearOutput();
    const urlPosition = { x: rows[row]!.indexOf('(https://example.com/same)') + 2, y: row + 1 };
    mouseEmitter.emit('mouse', { action: 'motion', button: 3, ...urlPosition });
    await terminal.flush();
    assert.ok(!highlightedText().some((text) => text.includes('example.com/same')));
    for (const action of ['press', 'release'] as const) {
      mouseEmitter.emit('mouse', { action, button: 0, ...urlPosition });
      await terminal.flush();
    }
    assert.deepEqual(opened, ['https://example.com/same']);
    opened.length = 0;
    await expectSelected('l', 'First');
    await terminal.input('\r');
    await expectSelected('\x1b[B', 'Second');
    await terminal.input('\r');
    await terminal.input('\x1b[B');
    await terminal.input('\x1b[B');
    await terminal.input('\r');
    await expectSelected('\x1b[A', 'Second');
    await terminal.input('s');
    await terminal.input('\r');
    await terminal.input('L');
    await terminal.input('\r');
    await terminal.input('l');
    await terminal.input('\r');
    assert.deepEqual(opened, [
      'https://example.com/same', 'https://example.com/same', 'https://example.com/last',
      'https://example.com/source', 'https://example.com/same',
    ]);
  } finally {
    terminal.close();
  }
});

it('scrolls to offscreen and wrapped links, then restores the previous view on Escape', async () => {
  const turn = appendUserAndAssistant(createEmptyChat(), 'Question', 'model');
  const messages = getActiveBranch(turn.chat);
  const firstUrl = 'https://example.com/' + 'a'.repeat(300);
  messages[1]!.content = [
    `[Opening link with a label that wraps](${firstUrl})`,
    ...Array.from({ length: 14 }, (_, index) => `Paragraph ${index + 1}`),
    'https://example.com/end',
  ].join('\n\n');
  const opened: string[] = [];
  const terminal = await renderTerminal(React.createElement(ChatView, {
    chatKey: 'scrollable-links', chat: turn.chat, messages,
    isStreaming: false, focused: true, width: 42, height: 11,
    onEditUserMessage: () => {}, onRegenerateMessage: () => {}, onSwitchBranch: () => {}, onCopyMessage: () => {},
    onOpenUrl: (url) => { opened.push(url); },
  }), 42, 11);
  const frame = () => stripVTControlCharacters(terminal.output()).trimEnd().split('\n').slice(-11).join('\n');
  try {
    const initialFrame = frame();
    assert.ok(initialFrame.includes('Paragraph 14'));
    await terminal.input('l');
    assert.ok(frame().includes('Opening link'));
    await terminal.input('\r');
    await terminal.input('\x1b[B');
    assert.ok(frame().includes('https://example.com/end'));
    await terminal.input('\r');
    await terminal.input('\x1b[A');
    assert.ok(frame().includes('Opening link'));
    await terminal.input('\x1b[27u');
    assert.equal(frame(), initialFrame);
    await terminal.input('\r');
    assert.deepEqual(opened, [firstUrl, 'https://example.com/end']);
  } finally {
    terminal.close();
  }
});

it('moves keyboard source selection even when the entire list fits on screen', async () => {
  const turn = appendUserAndAssistant(createEmptyChat(), 'Question', 'model');
  const messages = getActiveBranch(turn.chat);
  messages[1]!.content = 'Answer';
  messages[1]!.sources = Array.from({ length: 3 }, (_, i) => ({
    source: { name: `Source ${i + 1}`, url: `https://example.com/${i + 1}` },
  }));
  const opened: string[] = [];
  const terminal = await renderTerminal(React.createElement(ChatView, {
    chatKey: 'visible-sources', chat: turn.chat, messages,
    isStreaming: false, focused: true, width: 80, height: 20,
    onEditUserMessage: () => {}, onRegenerateMessage: () => {}, onSwitchBranch: () => {}, onCopyMessage: () => {},
    onOpenUrl: (url) => { opened.push(url); },
  }));
  const expectSelected = async (key: string, expected: string) => {
    terminal.clearOutput();
    await terminal.input(key);
    const highlights = [...terminal.output().matchAll(/\x1b\[7m([\s\S]*?)\x1b\[(?:27|0)m/g)]
      .map((match) => stripVTControlCharacters(match[1]!)).filter((text) => text.startsWith('Source'));
    assert.deepEqual(highlights, [expected]);
  };
  try {
    await expectSelected('s', 'Source 1');
    await expectSelected('\x1b[B', 'Source 2');
    await terminal.input('\r');
    await expectSelected('\x1b[B', 'Source 3');
    await terminal.input('\x1b[B');
    await terminal.input('\r');
    await expectSelected('\x1b[A', 'Source 2');
    await terminal.input('\r');
    assert.deepEqual(opened, ['https://example.com/2', 'https://example.com/3', 'https://example.com/2']);
    await terminal.input('s');
    await terminal.input('\r');
    assert.equal(opened.length, 3);
  } finally {
    terminal.close();
  }
});

it('scrolls only expanded sources with arrow keys and restores message navigation on collapse', async () => {
  const turn = appendUserAndAssistant(createEmptyChat(), 'Question', 'model');
  const messages = getActiveBranch(turn.chat);
  messages[1]!.content = 'Answer with sources';
  messages[1]!.sources = Array.from({ length: 18 }, (_, i) => ({
    source: { name: `Source ${String(i + 1).padStart(2, '0')}${i === 0 ? ' long title'.repeat(12) : ''}`, url: `https://example.com/${i}` },
  }));
  const copied: string[] = [];
  const terminal = await renderTerminal(React.createElement(ChatView, {
    chatKey: 'source-scroll', chat: turn.chat, messages,
    isStreaming: false, focused: true, width: 80, height: 12,
    onEditUserMessage: () => {}, onRegenerateMessage: () => {}, onSwitchBranch: () => {},
    onCopyMessage: (text) => { copied.push(text); },
  }));
  let frame = stripVTControlCharacters(terminal.output()).split('\n').slice(-12).join('\n');
  const input = async (key: string) => {
    terminal.clearOutput();
    await terminal.input(key);
    if (terminal.output()) frame = stripVTControlCharacters(terminal.output()).split('\n').slice(-12).join('\n');
  };
  try {
    await input('s');
    assert.ok(frame.includes('Source 01'));
    assert.ok(frame.includes('↑/↓:sources'));
    const top = frame;
    await input('\x1b[A');
    assert.equal(frame, top);
    await input('\x1b[B');
    assert.notEqual(frame, top);
    for (let i = 0; i < 25; i++) await input('\x1b[B');
    assert.ok(frame.includes('Source 18'));
    const bottom = frame;
    await input('\x1b[B');
    assert.equal(frame, bottom);
    await input('y');
    assert.deepEqual(copied, ['Answer with sources']);
    for (let i = 0; i < 25; i++) await input('\x1b[A');
    assert.ok(frame.includes('Source 01'));
    await input('y');
    assert.deepEqual(copied, ['Answer with sources', 'Answer with sources']);
    await input('s');
    assert.ok(frame.includes('Answer with sources'));
    assert.ok(frame.includes('↑/↓:msg'));
    await input('\x1b[A');
    await input('y');
    assert.equal(copied.at(-1), 'Question');
  } finally {
    terminal.close();
  }
});

it('keeps short source lists selected and releases source navigation when focus or chat changes', async () => {
  const turn = appendUserAndAssistant(createEmptyChat(), 'Question', 'model');
  const messages = getActiveBranch(turn.chat);
  messages[1]!.content = 'Answer';
  messages[1]!.sources = [{ source: { name: 'Source' } }];
  const copied: string[] = [];
  const props = {
    chatKey: 'short-sources', chat: turn.chat, messages,
    isStreaming: false, focused: true, width: 80, height: 20,
    onEditUserMessage: () => {}, onRegenerateMessage: () => {}, onSwitchBranch: () => {},
    onCopyMessage: (text: string) => { copied.push(text); },
  };
  const terminal = await renderTerminal(React.createElement(ChatView, props));
  try {
    await terminal.input('s');
    await terminal.input('\x1b[A');
    await terminal.input('\x1b[B');
    await terminal.input('y');
    assert.deepEqual(copied, ['Answer']);
    await terminal.rerender(React.createElement(ChatView, { ...props, focused: false }));
    await terminal.rerender(React.createElement(ChatView, props));
    await terminal.input('\x1b[A');
    await terminal.input('y');
    assert.equal(copied.at(-1), 'Question');
    await terminal.input('\x1b[B');
    await terminal.input('s');
    await terminal.input('s');
    await terminal.rerender(React.createElement(ChatView, { ...props, chatKey: 'another-chat' }));
    await terminal.input('\x1b[A');
    await terminal.input('y');
    assert.equal(copied.at(-1), 'Question');
  } finally {
    terminal.close();
  }
});

it('highlights and activates each branch arrow independently', async () => {
  const turn = appendUserAndAssistant(createEmptyChat(), 'Question', 'model');
  const regenerated = createRegenerateBranch(turn.chat, turn.assistantMessageId, 'model');
  const directions: string[] = [];
  const terminal = await renderTerminal(React.createElement(ChatView, {
    chatKey: 'branch-hover', chat: regenerated.chat, messages: getActiveBranch(regenerated.chat),
    isStreaming: false, focused: false, originX: 1, originY: 1, width: 80, height: 20,
    onEditUserMessage: () => {}, onRegenerateMessage: () => {}, onCopyMessage: () => {},
    onSwitchBranch: (_id, direction) => { directions.push(direction); },
  }));
  try {
    const rows = stripVTControlCharacters(terminal.output()).split('\n');
    const row = rows.findIndex((line) => line.includes('←/→'));
    assert.ok(row >= 0);
    const label = '[←/→ 2/2]';
    const start = rows[row]!.indexOf(label);
    assert.ok(start >= 0);
    for (let offset = 0; offset < label.length; offset++) {
      mouseEmitter.emit('mouse', { action: 'motion', button: 3, x: 1, y: 1 });
      await terminal.flush();
      terminal.clearOutput();
      const position = { x: start + offset + 1, y: row + 1 };
      mouseEmitter.emit('mouse', { action: 'motion', button: 3, ...position });
      await terminal.flush();
      const highlights = [...terminal.output().matchAll(/\x1b\[7m([\s\S]*?)\x1b\[(?:27|0)m/g)]
        .map((match) => stripVTControlCharacters(match[1]!));
      const char = label[offset]!;
      const isArrow = char === '←' || char === '→';
      if (isArrow) {
        assert.ok(highlights.length > 0);
        assert.ok(highlights.every((highlight) => highlight === char));
      } else {
        assert.deepEqual(highlights, []);
      }
      const previousCount = directions.length;
      for (const action of ['press', 'release'] as const) {
        mouseEmitter.emit('mouse', { action, button: 0, ...position });
        await terminal.flush();
      }
      assert.equal(directions.length, previousCount + Number(isArrow));
    }
    assert.deepEqual(directions, ['prev', 'next']);
  } finally {
    terminal.close();
  }
});

it('ignores mouse branch changes while streaming and permits them after completion', async () => {
  const turn = appendUserAndAssistant(createEmptyChat(), 'Question', 'model');
  const regenerated = createRegenerateBranch(turn.chat, turn.assistantMessageId, 'model');
  let switches = 0;
  const props = {
    chatKey: 'chat', chat: regenerated.chat, messages: getActiveBranch(regenerated.chat),
    isStreaming: true, focused: false, originX: 1, originY: 1, width: 80, height: 20,
    onEditUserMessage: () => {}, onRegenerateMessage: () => {},
    onSwitchBranch: () => { switches += 1; }, onCopyMessage: () => {},
  };
  const terminal = await renderTerminal(React.createElement(ChatView, props));
  const clickBranch = async () => {
    const rows = terminal.output().split('\n');
    const row = rows.findIndex((line) => line.includes('←/→'));
    assert.ok(row >= 0);
    const x = rows[row]!.indexOf('←') + 1;
    for (const action of ['press', 'release'] as const) {
      mouseEmitter.emit('mouse', { action, button: 0, x, y: row + 1 });
      await terminal.flush();
    }
  };
  try {
    await clickBranch();
    assert.equal(switches, 0);
    terminal.clearOutput();
    await terminal.rerender(React.createElement(ChatView, { ...props, isStreaming: false }));
    await clickBranch();
    assert.equal(switches, 1);
  } finally {
    terminal.close();
  }
});

for (const tab of ['files', 'knowledge'] as const) {
  it(`shows ${tab} without waiting for the other attachment list`, async () => {
    const files = Promise.withResolvers<FileItem[]>();
    const knowledge = Promise.withResolvers<KnowledgeItem[]>();
    const client = new OpenWebUIClient({ url: 'https://example.invalid' });
    Object.assign(client, { listFiles: () => files.promise, listKnowledge: () => knowledge.promise });
    const attached: ChatAttachment[] = [];
    const terminal = await renderTerminal(React.createElement(RagModal, {
      client, attachments: [], initialTab: tab, width: 76, height: 20,
      onToggleAttachment: attachment => { attached.push(attachment); }, onClose: () => {},
    }));
    try {
      assert.ok(terminal.output().includes(tab === 'files' ? 'Loading files...' : 'Loading knowledge bases...'));
      terminal.clearOutput();
      if (tab === 'files') files.resolve([{ id: 'file', filename: 'Ready file' }]);
      else knowledge.resolve([{ id: 'knowledge', name: 'Ready knowledge' }]);
      await terminal.flush();
      assert.ok(terminal.output().includes(tab === 'files' ? 'Ready file' : 'Ready knowledge'));
      await terminal.input('\r');
      assert.equal(attached[0]?.id, tab === 'files' ? 'file' : 'knowledge');
    } finally {
      terminal.close();
      files.resolve([]);
      knowledge.resolve([]);
    }
  });
}

it('does not attach an upload after its RAG modal is closed', async () => {
  let finishProcessing!: () => void;
  const processed = new Promise<void>((resolve) => { finishProcessing = resolve; });
  let uploaded = false;
  const client = {
    listFiles: async () => [], listKnowledge: async () => [],
    uploadFile: async () => { uploaded = true; return { id: 'file-id', filename: 'document.txt' }; },
    waitForFileProcessed: () => processed,
  } as unknown as OpenWebUIClient;
  let attached = 0;
  const terminal = await renderTerminal(React.createElement(RagModal, {
    client, attachments: [], initialTab: 'upload', width: 74, height: 18,
    onToggleAttachment: () => { attached += 1; }, onClose: () => {},
  }));
  try {
    await terminal.input('document.txt');
    await terminal.input('\r');
    assert.equal(uploaded, true);
    await terminal.rerender(React.createElement(Text, null, 'Closed'));
    finishProcessing();
    await terminal.flush();
    assert.equal(attached, 0);
  } finally {
    terminal.close();
  }
});
