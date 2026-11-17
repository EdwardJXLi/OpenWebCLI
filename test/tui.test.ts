import { it } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { Text } from 'ink';
import { FeaturesToolsModal } from '../src/tui/components/modals/FeaturesToolsModal.js';
import { RagModal } from '../src/tui/components/modals/RagModal.js';
import { ChatView } from '../src/tui/components/ChatView.js';
import { appendUserAndAssistant, createEmptyChat, createRegenerateBranch, getActiveBranch } from '../src/api/chatTree.js';
import type { OpenWebUIClient } from '../src/api/client.js';
import { mouseEmitter } from '../src/tui/utils/mouse.js';
import { renderTerminal } from './terminal.js';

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
