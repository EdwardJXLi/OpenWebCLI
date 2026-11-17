import { it } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { ToolInteractionModal } from '../src/tui/components/modals/ToolInteractionModal.js';
import type { ToolInteractionResponse } from '../src/api/types.js';
import { renderTerminal } from './terminal.js';

it('collects option and text answers under the server question IDs', async () => {
  const responses: ToolInteractionResponse[] = [];
  const terminal = await renderTerminal(React.createElement(ToolInteractionModal, {
    request: {
      id: 'call', name: 'ask_user', kind: 'question', arguments: {}, questions: [
        { id: 'destination', question: 'Where?', options: [{ label: 'Local', description: 'This machine' }], allow_other: false },
        { id: 'name', question: 'What name?' },
      ],
    },
    width: 74, height: 18, onRespond: (response) => { responses.push(response); },
  }));
  try {
    await terminal.input('\r');
    assert.equal(responses.length, 0);
    await terminal.input('Example');
    await terminal.input('\r');
    assert.deepEqual(responses, [{ action: 'answer', answers: {
      destination: { type: 'option', option_index: 0, label: 'Local', description: 'This machine' },
      name: { type: 'other', text: 'Example' },
    } }]);
  } finally { terminal.close(); }
});

it('requires an explicit approval and lets Escape reject the request', async () => {
  const responses: ToolInteractionResponse[] = [];
  const props = {
    request: { id: 'call', name: 'write_file', kind: 'approval' as const, arguments: { path: '/tmp/output.txt' } },
    width: 74, height: 18, onRespond: (response: ToolInteractionResponse) => { responses.push(response); },
  };
  const terminal = await renderTerminal(React.createElement(ToolInteractionModal, props));
  try {
    await terminal.input('\r');
    assert.equal(responses.length, 0);
    await terminal.input('y');
    assert.deepEqual(responses, [{ action: 'approve' }]);
    await terminal.input('\x1b[27u');
    assert.deepEqual(responses.at(-1), { action: 'reject' });
  } finally { terminal.close(); }
});
