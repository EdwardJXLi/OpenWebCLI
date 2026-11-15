import React, { useMemo, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import type { ChatTitleIdResponse, FolderItem } from '../../api/types.js';
import { TextInput } from './TextInput.js';

export type SidebarFilter = 'all' | 'pinned' | 'archived';

type SidebarRow =
  | { kind: 'section'; id: string; label: string }
  | {
      kind: 'folder';
      id: string;
      folder: FolderItem;
      depth: number;
      expanded: boolean;
      count: number;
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
  width: number;
  height: number;
  onChangeFilter: (filter: SidebarFilter) => void;
  onSearchChange: (q: string) => void;
  onSelectChat: (chatId: string) => void;
  onToggleFolder: (folder: FolderItem) => void;
  onCreateFolder: (name: string) => void;
  onRenameFolder: (folderId: string, name: string) => void;
  onDeleteFolder: (folderId: string) => void;
  onNewChat: () => void;
  onPinChat: (chatId: string) => void;
  onArchiveChat: (chatId: string) => void;
  onForkChat: (chatId: string) => void;
  onDeleteChat: (chatId: string) => void;
  onRenameChat: (chatId: string, newTitle: string) => void;
  onMoveChatFolder: (chatId: string) => void;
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
}: SidebarProps): React.JSX.Element {
  const [selectedIndex, setSelectedIndex] = useState(0);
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

  const rows = useMemo<SidebarRow[]>(() => {
    if (searchQuery.trim()) {
      return rootChats.map((chat) => ({
        kind: 'chat',
        id: `search:${chat.id}`,
        chat,
        depth: 0,
      }));
    }

    if (filter === 'pinned') {
      return pinnedChats.map((chat) => ({
        kind: 'chat',
        id: `pin:${chat.id}`,
        chat,
        depth: 0,
        pinned: true,
      }));
    }

    if (filter === 'archived') {
      return archivedChats.map((chat) => ({
        kind: 'chat',
        id: `arch:${chat.id}`,
        chat,
        depth: 0,
      }));
    }

    const out: SidebarRow[] = [];

    if (pinnedChats.length > 0) {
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
          count: chatsInFolder.length,
        });
        if (expanded) {
          appendFolderTree(folder.id, depth + 1);
          for (const chat of chatsInFolder) {
            out.push({
              kind: 'chat',
              id: `fchat:${folder.id}:${chat.id}`,
              chat,
              depth: depth + 1,
            });
          }
        }
      }
    };

    if (folders.length > 0) {
      out.push({ kind: 'section', id: 'sec:folders', label: 'Folders' });
      appendFolderTree(null, 0);
    }

    if (rootChats.length > 0) {
      if (pinnedChats.length > 0 || folders.length > 0) {
        out.push({ kind: 'section', id: 'sec:chats', label: 'Chats' });
      }
      for (const chat of rootChats) {
        out.push({
          kind: 'chat',
          id: `root:${chat.id}`,
          chat,
          depth: 0,
        });
      }
    }

    return out;
  }, [filter, searchQuery, pinnedChats, archivedChats, folders, folderChats, rootChats]);

  const selectableIndices = useMemo(
    () =>
      rows
        .map((r, i) => (r.kind === 'section' ? -1 : i))
        .filter((i) => i !== -1),
    [rows],
  );

  const safeIndex = useMemo(() => {
    if (rows.length === 0 || selectableIndices.length === 0) return 0;
    const clamped = Math.min(selectedIndex, rows.length - 1);
    if (rows[clamped]?.kind !== 'section') return clamped;
    return selectableIndices[0] ?? 0;
  }, [rows, selectableIndices, selectedIndex]);

  const selectedRow = rows[safeIndex];

  const moveSelection = (delta: 1 | -1) => {
    if (selectableIndices.length === 0) return;
    const pos = selectableIndices.indexOf(safeIndex);
    const nextPos =
      pos === -1
        ? 0
        : Math.max(0, Math.min(selectableIndices.length - 1, pos + delta));
    setSelectedIndex(selectableIndices[nextPos]!);
  };

  useInput(
    (input, key) => {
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
      if (key.return && selectedRow) {
        if (selectedRow.kind === 'folder') {
          onToggleFolder(selectedRow.folder);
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
      if (input === '1') {
        onChangeFilter('all');
        setSelectedIndex(0);
        return;
      }
      if (input === '2') {
        onChangeFilter('pinned');
        setSelectedIndex(0);
        return;
      }
      if (input === '3') {
        onChangeFilter('archived');
        setSelectedIndex(0);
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

  const listViewport = Math.max(3, height - (creatingFolder ? 8 : 7));
  const start = Math.max(
    0,
    Math.min(safeIndex - Math.floor(listViewport / 2), rows.length - listViewport),
  );
  const visible = rows.slice(start, start + listViewport);

  return (
    <Box
      flexDirection="column"
      width={width}
      height={height}
      borderStyle="single"
      borderColor={focused ? 'cyan' : 'gray'}
      paddingX={1}
    >
      <Box justifyContent="space-between">
        <Text bold color={focused ? 'cyan' : 'white'}>
          Chats
        </Text>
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

      <Box marginBottom={0}>
        {searching ? (
          <Box>
            <Text color="yellow">/ </Text>
            <TextInput
              value={searchQuery}
              onChange={onSearchChange}
              onSubmit={() => setSearching(false)}
              placeholder="search chats..."
              focus={searching && focused}
            />
          </Box>
        ) : creatingFolder ? (
          <Box>
            <Text color="yellow">+Folder: </Text>
            <TextInput
              value={newFolderName}
              onChange={setNewFolderName}
              onSubmit={(val) => {
                if (val.trim()) {
                  onCreateFolder(val.trim());
                }
                setCreatingFolder(false);
              }}
              placeholder="Folder name"
              focus={creatingFolder && focused}
            />
          </Box>
        ) : (
          <Text dimColor>
            {searchQuery ? `Filter: "${searchQuery}" (/ edit)` : '/ search  n chat  N folder'}
          </Text>
        )}
      </Box>

      <Box flexDirection="column" flexGrow={1} marginTop={1}>
        {visible.length === 0 ? (
          <Text dimColor>No chats</Text>
        ) : (
          visible.map((row, idx) => {
            const actualIdx = start + idx;
            const isSelected = focused && actualIdx === safeIndex;
            const maxChars = Math.max(8, width - 5);

            if (row.kind === 'section') {
              const secColor =
                row.label === 'Pinned'
                  ? 'yellow'
                  : row.label === 'Folders'
                    ? 'blue'
                    : 'cyan';
              return (
                <Text key={row.id} color={secColor} bold dimColor={!focused}>
                  ─ {row.label} ─
                </Text>
              );
            }

            if (row.kind === 'folder') {
              if (renamingTarget?.kind === 'folder' && renamingTarget.id === row.folder.id) {
                return (
                  <Box key={row.id}>
                    <Text color="yellow">Ren: </Text>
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
                    />
                  </Box>
                );
              }
              const indent = '  '.repeat(row.depth);
              const arrow = row.expanded ? '▾' : '▸';
              const label = `${indent}${arrow} ${row.folder.name} (${row.count})`;
              const clipped =
                label.length > maxChars ? `${label.slice(0, maxChars - 1)}…` : label;
              return (
                <Text key={row.id} inverse={isSelected} color="yellow" bold wrap="truncate">
                  {clipped}
                </Text>
              );
            }

            const chat = row.chat;
            const isActive = chat.id === activeChatId;
            if (renamingTarget?.kind === 'chat' && renamingTarget.id === chat.id) {
              return (
                <Box key={row.id}>
                  <Text color="yellow">Ren: </Text>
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
                  />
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
                color={isActive ? 'cyan' : row.pinned ? 'yellow' : undefined}
                bold={isActive}
                wrap="truncate"
              >
                {clipped}
              </Text>
            );
          })
        )}
      </Box>

      <Box>
        {confirmDelete ? (
          <Text color="red" bold>
            Delete {confirmDelete.kind}? (y/N)
          </Text>
        ) : (
          <Text dimColor={!focused} color={focused ? 'cyan' : undefined}>
            p:pin a:arch m:move r:ren d:del
          </Text>
        )}
      </Box>
    </Box>
  );
}
