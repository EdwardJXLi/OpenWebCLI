import React, { useMemo, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import type { ChatTitleIdResponse, FolderItem } from '../../api/types.js';
import { TextInput } from './TextInput.js';

export type SidebarFilter = 'all' | 'pinned' | 'archived';

export interface SidebarProps {
  chats: ChatTitleIdResponse[];
  folders: FolderItem[];
  activeChatId?: string;
  filter: SidebarFilter;
  searchQuery: string;
  focused: boolean;
  width: number;
  height: number;
  onChangeFilter: (filter: SidebarFilter) => void;
  onSearchChange: (q: string) => void;
  onSelectChat: (chatId: string) => void;
  onNewChat: () => void;
  onPinChat: (chatId: string) => void;
  onArchiveChat: (chatId: string) => void;
  onForkChat: (chatId: string) => void;
  onDeleteChat: (chatId: string) => void;
  onRenameChat: (chatId: string, newTitle: string) => void;
}

export function Sidebar({
  chats,
  folders,
  activeChatId,
  filter,
  searchQuery,
  focused,
  width,
  height,
  onChangeFilter,
  onSearchChange,
  onSelectChat,
  onNewChat,
  onPinChat,
  onArchiveChat,
  onForkChat,
  onDeleteChat,
  onRenameChat,
}: SidebarProps): React.JSX.Element {
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [searching, setSearching] = useState(false);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameText, setRenameText] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const folderMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const f of folders) {
      map.set(f.id, f.name);
    }
    return map;
  }, [folders]);

  const safeIndex = Math.min(selectedIndex, Math.max(0, chats.length - 1));
  const selectedChat = chats[safeIndex];

  useInput(
    (input, key) => {
      if (searching || renamingId) {
        if (key.escape) {
          setSearching(false);
          setRenamingId(null);
        }
        return;
      }

      if (confirmDeleteId) {
        if (input === 'y' || input === 'Y') {
          onDeleteChat(confirmDeleteId);
          setConfirmDeleteId(null);
        } else {
          setConfirmDeleteId(null);
        }
        return;
      }

      if (key.upArrow || input === 'k') {
        setSelectedIndex((i) => Math.max(0, i - 1));
        return;
      }
      if (key.downArrow || input === 'j') {
        setSelectedIndex((i) => Math.min(Math.max(0, chats.length - 1), i + 1));
        return;
      }
      if (key.return && selectedChat) {
        onSelectChat(selectedChat.id);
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
      if (selectedChat) {
        if (input === 'p') {
          onPinChat(selectedChat.id);
        } else if (input === 'a') {
          onArchiveChat(selectedChat.id);
        } else if (input === 'f') {
          onForkChat(selectedChat.id);
        } else if (input === 'd') {
          setConfirmDeleteId(selectedChat.id);
        } else if (input === 'r') {
          setRenamingId(selectedChat.id);
          setRenameText(selectedChat.title);
        }
      }
    },
    { isActive: focused },
  );

  const listViewport = Math.max(3, height - 7);
  const start = Math.max(
    0,
    Math.min(safeIndex - Math.floor(listViewport / 2), chats.length - listViewport),
  );
  const visible = chats.slice(start, start + listViewport);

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
          <Text color={filter === 'all' ? 'cyan' : 'gray'}>1:All</Text>
          <Text color={filter === 'pinned' ? 'cyan' : 'gray'}>2:Pin</Text>
          <Text color={filter === 'archived' ? 'cyan' : 'gray'}>3:Arch</Text>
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
        ) : (
          <Text dimColor>
            {searchQuery ? `Filter: "${searchQuery}" (/ to edit)` : '/ search  n new'}
          </Text>
        )}
      </Box>

      <Box flexDirection="column" flexGrow={1} marginTop={1}>
        {visible.length === 0 ? (
          <Text dimColor>No chats</Text>
        ) : (
          visible.map((chat, idx) => {
            const actualIdx = start + idx;
            const isSelected = focused && actualIdx === safeIndex;
            const isActive = chat.id === activeChatId;
            const folderName = chat.folder_id ? folderMap.get(chat.folder_id) : undefined;
            const prefix = `${chat.pinned ? '*' : ''}${isActive ? '> ' : '  '}`;
            const label = folderName ? `[${folderName}] ${chat.title}` : chat.title;
            const maxChars = Math.max(8, width - 6);
            const clipped =
              label.length > maxChars ? `${label.slice(0, maxChars - 1)}…` : label;

            if (renamingId === chat.id) {
              return (
                <Box key={chat.id}>
                  <Text color="yellow">Rename: </Text>
                  <TextInput
                    value={renameText}
                    onChange={setRenameText}
                    onSubmit={(val) => {
                      if (val.trim()) {
                        onRenameChat(chat.id, val.trim());
                      }
                      setRenamingId(null);
                    }}
                    focus={focused}
                  />
                </Box>
              );
            }

            return (
              <Text
                key={chat.id}
                inverse={isSelected}
                color={isActive ? 'cyan' : undefined}
                wrap="truncate"
              >
                {prefix}
                {clipped}
              </Text>
            );
          })
        )}
      </Box>

      <Box>
        {confirmDeleteId ? (
          <Text color="red">Delete chat? (y/N)</Text>
        ) : (
          <Text dimColor>p:pin a:arch r:ren f:fork d:del</Text>
        )}
      </Box>
    </Box>
  );
}
