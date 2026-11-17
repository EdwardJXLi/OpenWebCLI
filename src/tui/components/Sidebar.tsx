import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import type { ChatTitleIdResponse, FolderItem } from '../../api/types.js';
import { groupChatsByDate } from '../utils/chatGroups.js';
import { isSgrMouseInput } from '../utils/mouse.js';
import { TextInput } from './TextInput.js';

export type SidebarFilter = 'all' | 'pinned' | 'archived';

const FOLDER_CHAT_PAGE_SIZE = 10;

const SIDEBAR_HELP_TOKENS = [
  '↑↓:pick',
  '⏎:open',
  'n:new',
  'R:refresh',
  'd:del',
  'r:ren',
  'N:dir',
  'p:pin',
  'm:move',
  'a:arch',
  'f:fork',
];

function wrapTokens(tokens: string[], maxWidth: number, maxLines = Number.POSITIVE_INFINITY): string[] {
  const lines: string[] = [];
  let current = '';
  let index = 0;
  while (index < tokens.length) {
    const token = tokens[index]!;
    if (!current) {
      current = token;
      index += 1;
    } else if (current.length + 1 + token.length <= maxWidth) {
      current = `${current} ${token}`;
      index += 1;
    } else if (lines.length + 1 < maxLines) {
      lines.push(current);
      current = '';
    } else {
      const parts = current.split(' ');
      const base = parts.length > 1 ? parts.slice(0, -1).join(' ') : current;
      const line = `${base} …`;
      lines.push(line.length <= maxWidth ? line : `${line.slice(0, maxWidth - 1)}…`);
      return lines;
    }
  }
  if (current) {
    lines.push(current);
  }
  return lines;
}

type SidebarRow =
  | { kind: 'new_chat'; id: string }
  | { kind: 'new_folder_chat'; id: string; folder: FolderItem; depth: number }
  | { kind: 'show_more'; id: string; folderId: string; depth: number }
  | { kind: 'spacer'; id: string }
  | { kind: 'section'; id: string; label: string; depth?: number; muted?: boolean }
  | {
      kind: 'folder';
      id: string;
      folder: FolderItem;
      depth: number;
      expanded: boolean;
      count?: number;
    }
  | {
      kind: 'chat';
      id: string;
      chat: ChatTitleIdResponse;
      depth: number;
      pinned?: boolean;
    };

export interface SidebarProps {
  rootChats: ChatTitleIdResponse[];
  pinnedChats: ChatTitleIdResponse[];
  archivedChats: ChatTitleIdResponse[];
  folders: FolderItem[];
  folderChats: Record<string, ChatTitleIdResponse[]>;
  activeChatId?: string;
  filter: SidebarFilter;
  searchQuery: string;
  focused: boolean;
  externalMouse?: { seq: number; action: 'wheel_up' | 'wheel_down' | 'click'; localY: number; localX: number };
  width: number;
  height: number;
  onChangeFilter: (filter: SidebarFilter) => void;
  onSearchChange: (q: string) => void;
  onSelectChat: (chatId: string) => void;
  onToggleFolder: (folder: FolderItem) => void;
  onCreateFolder: (name: string) => void;
  onRenameFolder: (folderId: string, name: string) => void;
  onDeleteFolder: (folderId: string) => void;
  onNewChat: (folderId?: string) => void;
  onPinChat: (chatId: string) => void;
  onArchiveChat: (chatId: string) => void;
  onForkChat: (chatId: string) => void;
  onDeleteChat: (chatId: string) => void;
  onRenameChat: (chatId: string, newTitle: string) => void;
  onMoveChatFolder: (chatId: string) => void;
  onRefresh: () => void;
}

export function Sidebar({
  rootChats,
  pinnedChats,
  archivedChats,
  folders,
  folderChats,
  activeChatId,
  filter,
  searchQuery,
  focused,
  externalMouse,
  width,
  height,
  onChangeFilter,
  onSearchChange,
  onSelectChat,
  onToggleFolder,
  onCreateFolder,
  onRenameFolder,
  onDeleteFolder,
  onNewChat,
  onPinChat,
  onArchiveChat,
  onForkChat,
  onDeleteChat,
  onRenameChat,
  onMoveChatFolder,
  onRefresh,
}: SidebarProps): React.JSX.Element {
  // A modal remount must not replay the previous sidebar request.
  const lastMouseSeqRef = useRef(externalMouse?.seq);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [scrollTop, setScrollTop] = useState(0);
  const [visibleFolderChatCounts, setVisibleFolderChatCounts] = useState<Record<string, number>>({});
  const [searching, setSearching] = useState(false);
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [renamingTarget, setRenamingTarget] = useState<{
    kind: 'chat' | 'folder';
    id: string;
  } | null>(null);
  const [renameText, setRenameText] = useState('');
  const [confirmDelete, setConfirmDelete] = useState<{
    kind: 'chat' | 'folder';
    id: string;
  } | null>(null);

  useEffect(() => {
    if (!focused) {
      setSearching(false);
      setRenamingTarget(null);
      setCreatingFolder(false);
      setConfirmDelete(null);
    }
  }, [focused]);

  useEffect(() => {
    const expandedIds = new Set(folders.filter(folder => folder.is_expanded).map(folder => folder.id));
    setVisibleFolderChatCounts((prev) => {
      const entries = Object.entries(prev);
      const retained = entries.filter(([id]) => expandedIds.has(id));
      return retained.length === entries.length ? prev : Object.fromEntries(retained);
    });
  }, [folders]);

  const rows = useMemo<SidebarRow[]>(() => {
    const newChatRow: SidebarRow = { kind: 'new_chat', id: 'action:new_chat' };

    if (searchQuery.trim()) {
      return [
        newChatRow,
        { kind: 'spacer', id: 'spc:top' },
        ...rootChats.map((chat) => ({
          kind: 'chat' as const,
          id: `search:${chat.id}`,
          chat,
          depth: 0,
        })),
      ];
    }

    if (filter === 'pinned') {
      return [
        newChatRow,
        { kind: 'spacer', id: 'spc:top' },
        ...pinnedChats.map((chat) => ({
          kind: 'chat' as const,
          id: `pin:${chat.id}`,
          chat,
          depth: 0,
          pinned: true,
        })),
      ];
    }

    if (filter === 'archived') {
      return [
        newChatRow,
        { kind: 'spacer', id: 'spc:top' },
        ...archivedChats.map((chat) => ({
          kind: 'chat' as const,
          id: `arch:${chat.id}`,
          chat,
          depth: 0,
        })),
      ];
    }

    const out: SidebarRow[] = [newChatRow];

    if (pinnedChats.length > 0) {
      out.push({ kind: 'spacer', id: 'spc:pinned' });
      out.push({ kind: 'section', id: 'sec:pinned', label: 'Pinned' });
      for (const chat of pinnedChats) {
        out.push({
          kind: 'chat',
          id: `pin:${chat.id}`,
          chat,
          depth: 0,
          pinned: true,
        });
      }
    }

    const childrenByParent = new Map<string | null, FolderItem[]>();
    for (const folder of folders) {
      const pid = folder.parent_id ?? null;
      const list = childrenByParent.get(pid) ?? [];
      list.push(folder);
      childrenByParent.set(pid, list);
    }

    const appendFolderTree = (parentId: string | null, depth: number) => {
      const list = childrenByParent.get(parentId) ?? [];
      for (const folder of list) {
        const chatsInFolder = folderChats[folder.id] ?? [];
        const expanded = folder.is_expanded ?? false;
        out.push({
          kind: 'folder',
          id: `folder:${folder.id}`,
          folder,
          depth,
          expanded,
          count: folderChats[folder.id] ? chatsInFolder.length : undefined,
        });
        if (expanded) {
          out.push({
            kind: 'new_folder_chat',
            id: `fnew:${folder.id}`,
            folder,
            depth: depth + 1,
          });
          appendFolderTree(folder.id, depth + 1);
          const visibleChatCount = visibleFolderChatCounts[folder.id] ?? FOLDER_CHAT_PAGE_SIZE;
          let remaining = visibleChatCount;
          for (const group of groupChatsByDate(chatsInFolder)) {
            if (remaining === 0) break;
            const visibleChats = group.chats.slice(0, remaining);
            remaining -= visibleChats.length;
            out.push({
              kind: 'section',
              id: `sec:fchats:${folder.id}:${group.key}`,
              label: group.label,
              depth: depth + 1,
              muted: true,
            });
            for (const chat of visibleChats) {
              out.push({
                kind: 'chat',
                id: `fchat:${folder.id}:${chat.id}`,
                chat,
                depth: depth + 1,
              });
            }
          }
          if (chatsInFolder.length > visibleChatCount) {
            out.push({
              kind: 'show_more',
              id: `fmore:${folder.id}`,
              folderId: folder.id,
              depth: depth + 1,
            });
          }
        }
      }
    };

    if (folders.length > 0) {
      out.push({ kind: 'spacer', id: 'spc:folders' });
      out.push({ kind: 'section', id: 'sec:folders', label: 'Folders' });
      appendFolderTree(null, 0);
    }

    if (rootChats.length > 0) {
      out.push({ kind: 'spacer', id: 'spc:chats' });
      out.push({ kind: 'section', id: 'sec:chats', label: 'Chats' });
      for (const group of groupChatsByDate(rootChats)) {
        out.push({
          kind: 'section',
          id: `sec:chats:${group.key}`,
          label: group.label,
          muted: true,
        });
        for (const chat of group.chats) {
          out.push({
            kind: 'chat',
            id: `root:${chat.id}`,
            chat,
            depth: 0,
          });
        }
      }
    }

    return out;
  }, [filter, searchQuery, pinnedChats, archivedChats, folders, folderChats, rootChats, visibleFolderChatCounts]);

  const selectableIndices = useMemo(
    () =>
      rows
        .map((r, i) => (r.kind === 'section' || r.kind === 'spacer' ? -1 : i))
        .filter((i) => i !== -1),
    [rows],
  );

  const safeIndex = useMemo(() => {
    if (rows.length === 0 || selectableIndices.length === 0) return 0;
    const clamped = Math.min(selectedIndex, rows.length - 1);
    const kind = rows[clamped]?.kind;
    if (kind !== 'section' && kind !== 'spacer') return clamped;
    return selectableIndices[0] ?? 0;
  }, [rows, selectableIndices, selectedIndex]);

  const selectedRow = rows[safeIndex];

  const innerWidth = Math.max(10, width - 4);
  const footerLines = confirmDelete
    ? [`Delete ${confirmDelete.kind}? (y/N)`]
    : !focused
      ? ['Tab:chats']
      : wrapTokens(SIDEBAR_HELP_TOKENS, innerWidth, 2);
  const footerHeight = footerLines.length;
  const listViewport = Math.max(3, height - 5 - footerHeight);
  const maxScrollTop = Math.max(0, rows.length - listViewport);
  const clampedScrollTop = Math.min(scrollTop, maxScrollTop);

  const ensureVisible = (idx: number) => {
    setScrollTop((prev) => {
      const top = Math.min(prev, maxScrollTop);
      if (idx < top) {
        if (idx > 0 && rows[idx - 1]?.kind === 'section' && idx - 1 < top) {
          return idx - 1;
        }
        return idx;
      }
      if (idx >= top + listViewport) {
        return Math.min(maxScrollTop, idx - listViewport + 1);
      }
      return top;
    });
  };

  const moveSelection = (delta: number) => {
    if (selectableIndices.length === 0) return;
    const pos = selectableIndices.indexOf(safeIndex);
    const nextPos =
      pos === -1
        ? 0
        : Math.max(0, Math.min(selectableIndices.length - 1, pos + delta));
    const nextIdx = selectableIndices[nextPos]!;
    setSelectedIndex(nextIdx);
    ensureVisible(nextIdx);
  };

  const showMoreFolderChats = (folderId: string) => {
    setVisibleFolderChatCounts((prev) => ({
      ...prev,
      [folderId]: (prev[folderId] ?? FOLDER_CHAT_PAGE_SIZE) + FOLDER_CHAT_PAGE_SIZE,
    }));
  };

  useEffect(() => {
    if (!externalMouse || externalMouse.seq === 0 || externalMouse.seq === lastMouseSeqRef.current) return;
    lastMouseSeqRef.current = externalMouse.seq;
    if (externalMouse.action === 'wheel_up') {
      setScrollTop((s) => Math.max(0, Math.min(s, maxScrollTop) - 2));
      return;
    }
    if (externalMouse.action === 'wheel_down') {
      setScrollTop((s) => Math.min(maxScrollTop, Math.min(s, maxScrollTop) + 2));
      return;
    }
    if (externalMouse.action === 'click') {
      if (externalMouse.localY === 1) {
        const rightEnd = width - 2;
        const archStart = rightEnd - 6;
        const pinStart = archStart - 6;
        const allStart = pinStart - 6;
        if (externalMouse.localX >= archStart && externalMouse.localX <= rightEnd) {
          onChangeFilter('archived');
          setSelectedIndex(0);
          setScrollTop(0);
        } else if (externalMouse.localX >= pinStart && externalMouse.localX < archStart) {
          onChangeFilter('pinned');
          setSelectedIndex(0);
          setScrollTop(0);
        } else if (externalMouse.localX >= allStart && externalMouse.localX < pinStart) {
          onChangeFilter('all');
          setSelectedIndex(0);
          setScrollTop(0);
        }
        return;
      }
      if (externalMouse.localY === 2) {
        if (!creatingFolder) {
          setSearching(true);
        }
        return;
      }
      const listRowIdx = externalMouse.localY - 4;
      if (listRowIdx >= 0 && listRowIdx < listViewport) {
        const targetIdx = clampedScrollTop + listRowIdx;
        const target = rows[targetIdx];
        if (!target || target.kind === 'section' || target.kind === 'spacer') return;
        setSelectedIndex(targetIdx);
        if (target.kind === 'new_chat') {
          onNewChat();
        } else if (target.kind === 'new_folder_chat') {
          onNewChat(target.folder.id);
        } else if (target.kind === 'folder') {
          onToggleFolder(target.folder);
        } else if (target.kind === 'show_more') {
          showMoreFolderChats(target.folderId);
        } else if (target.kind === 'chat') {
          onSelectChat(target.chat.id);
        }
      }
    }
  }, [externalMouse]);

  useInput(
    (input, key) => {
      if (isSgrMouseInput(input)) {
        return;
      }

      if (searching || renamingTarget || creatingFolder) {
        if (key.escape) {
          setSearching(false);
          setRenamingTarget(null);
          setCreatingFolder(false);
        }
        return;
      }

      if (confirmDelete) {
        if (input === 'y' || input === 'Y') {
          if (confirmDelete.kind === 'chat') {
            onDeleteChat(confirmDelete.id);
          } else {
            onDeleteFolder(confirmDelete.id);
          }
          setConfirmDelete(null);
        } else {
          setConfirmDelete(null);
        }
        return;
      }

      if (key.upArrow || input === 'k') {
        moveSelection(-1);
        return;
      }
      if (key.downArrow || input === 'j') {
        moveSelection(1);
        return;
      }
      if (key.pageUp) {
        moveSelection(-Math.max(3, listViewport - 1));
        return;
      }
      if (key.pageDown) {
        moveSelection(Math.max(3, listViewport - 1));
        return;
      }
      if (key.home) {
        if (selectableIndices[0] !== undefined) {
          setSelectedIndex(selectableIndices[0]);
          setScrollTop(0);
        }
        return;
      }
      if (key.end || input === 'G') {
        const last = selectableIndices[selectableIndices.length - 1];
        if (last !== undefined) {
          setSelectedIndex(last);
          ensureVisible(last);
        }
        return;
      }
      if (key.return && selectedRow) {
        if (selectedRow.kind === 'new_chat') {
          onNewChat();
        } else if (selectedRow.kind === 'new_folder_chat') {
          onNewChat(selectedRow.folder.id);
        } else if (selectedRow.kind === 'folder') {
          onToggleFolder(selectedRow.folder);
        } else if (selectedRow.kind === 'show_more') {
          showMoreFolderChats(selectedRow.folderId);
        } else if (selectedRow.kind === 'chat') {
          onSelectChat(selectedRow.chat.id);
        }
        return;
      }
      if ((key.rightArrow || key.leftArrow || input === ' ') && selectedRow?.kind === 'folder') {
        onToggleFolder(selectedRow.folder);
        return;
      }
      if (input === '/') {
        setSearching(true);
        return;
      }
      if (input === 'n') {
        onNewChat();
        return;
      }
      if (input === 'N') {
        setNewFolderName('');
        setCreatingFolder(true);
        return;
      }
      if (input === 'R') {
        onRefresh();
        return;
      }
      if (input === '1') {
        onChangeFilter('all');
        setSelectedIndex(0);
        setScrollTop(0);
        return;
      }
      if (input === '2') {
        onChangeFilter('pinned');
        setSelectedIndex(0);
        setScrollTop(0);
        return;
      }
      if (input === '3') {
        onChangeFilter('archived');
        setSelectedIndex(0);
        setScrollTop(0);
        return;
      }
      if (selectedRow?.kind === 'chat') {
        const chatId = selectedRow.chat.id;
        if (input === 'p') {
          onPinChat(chatId);
        } else if (input === 'a') {
          onArchiveChat(chatId);
        } else if (input === 'f') {
          onForkChat(chatId);
        } else if (input === 'm') {
          onMoveChatFolder(chatId);
        } else if (input === 'd') {
          setConfirmDelete({ kind: 'chat', id: chatId });
        } else if (input === 'r') {
          setRenamingTarget({ kind: 'chat', id: chatId });
          setRenameText(selectedRow.chat.title);
        }
      } else if (selectedRow?.kind === 'folder') {
        const folderId = selectedRow.folder.id;
        if (input === 'd') {
          setConfirmDelete({ kind: 'folder', id: folderId });
        } else if (input === 'r') {
          setRenamingTarget({ kind: 'folder', id: folderId });
          setRenameText(selectedRow.folder.name);
        }
      }
    },
    { isActive: focused },
  );

  const visible = rows.slice(clampedScrollTop, clampedScrollTop + listViewport);
  const showHeaderTitle = innerWidth >= 24;

  return (
    <Box
      flexDirection="column"
      width={width}
      height={height}
      borderStyle="single"
      borderColor={focused ? 'cyan' : 'gray'}
      paddingX={1}
    >
      <Box justifyContent={showHeaderTitle ? 'space-between' : 'flex-end'} width={innerWidth} height={1} flexShrink={0}>
        {showHeaderTitle && (
          <Text bold color={focused ? 'cyan' : 'white'} wrap="truncate">
            Chats
          </Text>
        )}
        <Box gap={1}>
          <Text color={filter === 'all' ? 'cyan' : 'gray'} bold={filter === 'all'}>
            1:All
          </Text>
          <Text color={filter === 'pinned' ? 'yellow' : 'gray'} bold={filter === 'pinned'}>
            2:Pin
          </Text>
          <Text color={filter === 'archived' ? 'magenta' : 'gray'} bold={filter === 'archived'}>
            3:Arch
          </Text>
        </Box>
      </Box>

      <Box width={innerWidth} height={1} flexShrink={0}>
        {searching ? (
          <Box width={innerWidth} height={1}>
            <Text color="yellow">/ </Text>
            <Box width={Math.max(6, innerWidth - 2)} height={1}>
              <TextInput
                value={searchQuery}
                onChange={onSearchChange}
                onSubmit={() => setSearching(false)}
                placeholder="search..."
                focus={searching && focused}
                maxWidth={Math.max(6, innerWidth - 2)}
              />
            </Box>
          </Box>
        ) : creatingFolder ? (
          <Box width={innerWidth} height={1}>
            <Text color="yellow">+Dir: </Text>
            <Box width={Math.max(6, innerWidth - 6)} height={1}>
              <TextInput
                value={newFolderName}
                onChange={setNewFolderName}
                onSubmit={(val) => {
                  if (val.trim()) {
                    onCreateFolder(val.trim());
                  }
                  setCreatingFolder(false);
                }}
                placeholder="Folder"
                focus={creatingFolder && focused}
                maxWidth={Math.max(6, innerWidth - 6)}
              />
            </Box>
          </Box>
        ) : (
          <Text dimColor wrap="truncate-end">
            {searchQuery ? `Filter: "${searchQuery}" (/ edit)` : '/: find'}
          </Text>
        )}
      </Box>

      <Box flexDirection="column" flexGrow={1} flexShrink={1} overflow="hidden" marginTop={1} height={listViewport}>
        {visible.length === 0 ? (
          <Text dimColor>No chats</Text>
        ) : (
          visible.map((row, idx) => {
            const actualIdx = clampedScrollTop + idx;
            const isSelected = focused && actualIdx === safeIndex;
            const maxChars = Math.max(8, innerWidth - 1);

            if (row.kind === 'new_chat') {
              return (
                <Text
                  key={row.id}
                  inverse={isSelected}
                  color="green"
                  bold
                  wrap="truncate-end"
                >
                  + New Chat
                </Text>
              );
            }

            if (row.kind === 'spacer') {
              return <Text key={row.id}> </Text>;
            }

            if (row.kind === 'section') {
              const secColor =
                row.label === 'Pinned'
                  ? 'yellow'
                  : row.label === 'Folders'
                    ? 'blue'
                    : 'cyan';
              const indent = '  '.repeat(row.depth ?? 0);
              return (
                <Text
                  key={row.id}
                  color={row.muted ? 'gray' : secColor}
                  bold={!row.muted}
                  dimColor={row.muted && !focused}
                  wrap="truncate-end"
                >
                  {`${indent}─ ${row.label} ─`}
                </Text>
              );
            }

            if (row.kind === 'new_folder_chat') {
              const indent = '  '.repeat(row.depth + 1);
              return (
                <Text
                  key={row.id}
                  inverse={isSelected}
                  color="green"
                  bold
                  wrap="truncate-end"
                >
                  {indent}+ New Chat
                </Text>
              );
            }

            if (row.kind === 'show_more') {
              const indent = '  '.repeat(row.depth + 1);
              return (
                <Text key={row.id} inverse={isSelected} color={isSelected ? 'whiteBright' : 'gray'} wrap="truncate-end">
                  {indent}Show more
                </Text>
              );
            }

            if (row.kind === 'folder') {
              if (renamingTarget?.kind === 'folder' && renamingTarget.id === row.folder.id) {
                return (
                  <Box key={row.id} width={innerWidth} height={1}>
                    <Text color="yellow">Ren: </Text>
                    <Box width={Math.max(6, innerWidth - 5)} height={1}>
                      <TextInput
                        value={renameText}
                        onChange={setRenameText}
                        onSubmit={(val) => {
                          if (val.trim()) {
                            onRenameFolder(row.folder.id, val.trim());
                          }
                          setRenamingTarget(null);
                        }}
                        focus={focused}
                        maxWidth={Math.max(6, innerWidth - 5)}
                      />
                    </Box>
                  </Box>
                );
              }
              const indent = '  '.repeat(row.depth);
              const arrow = row.expanded ? '▾' : '▸';
              const label = `${indent}${arrow} ${row.folder.name}${row.count === undefined ? '' : ` (${row.count})`}`;
              const clipped =
                label.length > maxChars ? `${label.slice(0, maxChars - 1)}…` : label;
              return (
                <Text key={row.id} inverse={isSelected} color="yellow" bold wrap="truncate-end">
                  {clipped}
                </Text>
              );
            }

            const chat = row.chat;
            const isActive = chat.id === activeChatId;
            if (renamingTarget?.kind === 'chat' && renamingTarget.id === chat.id) {
              return (
                <Box key={row.id} width={innerWidth} height={1}>
                  <Text color="yellow">Ren: </Text>
                  <Box width={Math.max(6, innerWidth - 5)} height={1}>
                    <TextInput
                      value={renameText}
                      onChange={setRenameText}
                      onSubmit={(val) => {
                        if (val.trim()) {
                          onRenameChat(chat.id, val.trim());
                        }
                        setRenamingTarget(null);
                      }}
                      focus={focused}
                      maxWidth={Math.max(6, innerWidth - 5)}
                    />
                  </Box>
                </Box>
              );
            }

            const indent = '  '.repeat(row.depth);
            const prefix = `${indent}${row.pinned ? '★ ' : isActive ? '● ' : '  '}`;
            const label = `${prefix}${chat.title}`;
            const clipped =
              label.length > maxChars ? `${label.slice(0, maxChars - 1)}…` : label;

            return (
              <Text
                key={row.id}
                inverse={isSelected}
                color={isActive ? 'cyan' : row.pinned ? 'yellow' : 'whiteBright'}
                bold={isActive}
                wrap="truncate-end"
              >
                {clipped}
              </Text>
            );
          })
        )}
      </Box>

      <Box flexDirection="column" width={innerWidth} height={footerHeight} flexShrink={0}>
        {confirmDelete ? (
          <Text color="red" bold wrap="truncate-end">
            {footerLines[0]}
          </Text>
        ) : (
          footerLines.map((line, i) => (
            <Text
              key={`footer:${i}`}
              dimColor={!focused}
              color={focused ? 'cyan' : undefined}
              wrap="truncate-end"
            >
              {line}
            </Text>
          ))
        )}
      </Box>
    </Box>
  );
}
