import { it } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { stripVTControlCharacters } from 'node:util';
import type { ChatTitleIdResponse } from '../src/api/types.js';
import { Sidebar, type SidebarProps } from '../src/tui/components/Sidebar.js';
import { renderTerminal } from './terminal.js';

function chats(prefix: string, count: number): ChatTitleIdResponse[] {
  const now = Math.floor(Date.now() / 1000);
  return Array.from({ length: count }, (_, index) => ({
    id: `${prefix}-${index + 1}`,
    title: `${prefix}-${String(index + 1).padStart(2, '0')}`,
    created_at: now - index * 86400,
    updated_at: now - index * 86400,
  })).reverse();
}

function sidebarProps(overrides: Partial<SidebarProps> = {}): SidebarProps {
  return {
    rootChats: [], pinnedChats: [], historyChats: [], loadingHistory: false, hasMoreHistory: false, folders: [], folderChats: {},
    filter: 'all', searchQuery: '', searching: false, focused: true, width: 50, height: 100,
    onChangeFilter: () => {}, onSearchFocusChange: () => {}, onSearchChange: () => {}, onLoadMoreHistory: () => {}, onSelectChat: () => {},
    onToggleFolder: () => {}, onCreateFolder: () => {}, onRenameFolder: () => {},
    onDeleteFolder: () => {}, onNewChat: () => {}, onPinChat: () => {},
    onArchiveChat: () => {}, onForkChat: () => {}, onDeleteChat: () => {},
    onRenameChat: () => {}, onMoveChatFolder: () => {}, onRefresh: () => {},
    ...overrides,
  };
}

function renderedChats(output: string, prefix: string): string[] {
  return [...new Set(output.match(new RegExp(`${prefix}-\\d{2}`, 'g')) ?? [])];
}

it('reveals folder chats in batches of ten through keyboard navigation', async () => {
  const items = chats('CHAT', 25);
  const selected: string[] = [];
  const props = sidebarProps({
    folders: [{ id: 'folder', name: 'Folder', is_expanded: true }],
    folderChats: { folder: items },
    onSelectChat: (id) => { selected.push(id); },
  });
  const terminal = await renderTerminal(React.createElement(Sidebar, props), 50, 100);
  try {
    assert.deepEqual(renderedChats(terminal.output(), 'CHAT'), items.toReversed().slice(0, 10).map(chat => chat.title));
    assert.ok(terminal.output().includes('Show more'));

    for (const count of [20, 25]) {
      await terminal.input('G');
      await terminal.input('k');
      terminal.clearOutput();
      await terminal.input('\r');
      assert.deepEqual(renderedChats(terminal.output(), 'CHAT'), items.toReversed().slice(0, count).map(chat => chat.title));
      assert.equal(terminal.output().includes('Show more'), count < items.length);
    }
    assert.deepEqual(selected, []);
    await terminal.input('G');
    await terminal.input('k');
    await terminal.input('\r');
    assert.deepEqual(selected, [items[0]!.id]);

    await terminal.rerender(React.createElement(Sidebar, {
      ...props,
      folders: props.folders.map(folder => ({ ...folder, is_expanded: false })),
    }));
    terminal.clearOutput();
    await terminal.rerender(React.createElement(Sidebar, props));
    assert.deepEqual(renderedChats(terminal.output(), 'CHAT'), items.toReversed().slice(0, 10).map(chat => chat.title));
    assert.ok(terminal.output().includes('Show more'));
  } finally {
    terminal.close();
  }
});

it('reveals nested folders independently through mouse clicks', async () => {
  const props = sidebarProps({
    folders: [
      { id: 'parent', name: 'Parent', is_expanded: true },
      { id: 'child', name: 'Child', parent_id: 'parent', is_expanded: true },
    ],
    folderChats: { parent: chats('PARENT', 11), child: chats('CHILD', 21) },
  });
  const terminal = await renderTerminal(React.createElement(Sidebar, props), 50, 100);
  let seq = 0;
  const clickShowMore = async (last = false) => {
    const output = stripVTControlCharacters(terminal.output());
    const rows = output.slice(output.lastIndexOf('┌')).split('\n');
    const localY = last
      ? rows.findLastIndex(row => row.includes('Show more'))
      : rows.findIndex(row => row.includes('Show more'));
    assert.ok(localY >= 0);
    terminal.clearOutput();
    await terminal.rerender(React.createElement(Sidebar, {
      ...props,
      externalMouse: { seq: ++seq, action: 'click', localY, localX: 10 },
    }));
  };
  try {
    assert.equal(renderedChats(terminal.output(), 'PARENT').length, 10);
    assert.equal(renderedChats(terminal.output(), 'CHILD').length, 10);

    await clickShowMore();
    assert.equal(renderedChats(terminal.output(), 'PARENT').length, 10);
    assert.equal(renderedChats(terminal.output(), 'CHILD').length, 20);

    await clickShowMore(true);
    assert.equal(renderedChats(terminal.output(), 'PARENT').length, 11);
    assert.equal(renderedChats(terminal.output(), 'CHILD').length, 20);

    await terminal.rerender(React.createElement(Sidebar, {
      ...props,
      folders: props.folders.map(folder => folder.id === 'child'
        ? { ...folder, is_expanded: false }
        : folder),
    }));
    terminal.clearOutput();
    await terminal.rerender(React.createElement(Sidebar, props));
    assert.equal(renderedChats(terminal.output(), 'PARENT').length, 11);
    assert.equal(renderedChats(terminal.output(), 'CHILD').length, 10);
  } finally {
    terminal.close();
  }
});
