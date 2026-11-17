import React, { useEffect, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import type { OpenWebUIClient } from '../../../api/client.js';
import type { FolderItem, TagItem } from '../../../api/types.js';
import { useMouse } from '../../utils/useMouse.js';
import { TextInput } from '../TextInput.js';
import { ModalFrame } from './ModalFrame.js';

export interface ChatMetaModalProps {
  client: OpenWebUIClient;
  chatId?: string;
  isTemporary?: boolean;
  folders: FolderItem[];
  currentFolderId?: string | null;
  initialTab?: 'tags' | 'folder';
  width: number;
  height: number;
  originX?: number;
  originY?: number;
  onUpdated: (folderId?: string | null, createdFolder?: FolderItem) => void;
  onClose: () => void;
}

export function ChatMetaModal({
  client,
  chatId,
  isTemporary,
  folders,
  currentFolderId,
  initialTab = 'tags',
  width,
  height,
  originX = 1,
  originY = 1,
  onUpdated,
  onClose,
}: ChatMetaModalProps): React.JSX.Element {
  const [tab, setTab] = useState<'tags' | 'folder'>(initialTab);
  const [tags, setTags] = useState<TagItem[]>([]);
  const [newTag, setNewTag] = useState('');
  const [folderIdx, setFolderIdx] = useState(0);
  const [newFolderName, setNewFolderName] = useState('');
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [status, setStatus] = useState<string | null>(null);

  useEffect(() => {
    if (!chatId || isTemporary) return;
    void client
      .getChatTags(chatId)
      .then(setTags)
      .catch(() => setTags([]));
  }, [client, chatId, isTemporary]);

  const folderOptions: Array<{ id: string | null; name: string }> = [
    { id: null, name: '(No folder / root)' },
    ...folders.map((f) => ({ id: f.id, name: f.name })),
  ];
  const safeFolderIdx = Math.min(folderIdx, Math.max(0, folderOptions.length - 1));

  const moveToOption = (chosen: { id: string | null; name: string }) => {
    if (!chatId) return;
    void client
      .moveChatToFolder(chatId, chosen.id)
      .then(() => {
        setStatus(`Moved to ${chosen.name}`);
        onUpdated(chosen.id);
      })
      .catch((err: unknown) =>
        setStatus(err instanceof Error ? err.message : 'Move failed'),
      );
  };

  useInput((input, key) => {
    if (key.escape) {
      if (creatingFolder) {
        setCreatingFolder(false);
      } else {
        onClose();
      }
      return;
    }
    if (key.tab) {
      setTab((t) => (t === 'tags' ? 'folder' : 'tags'));
      return;
    }
    if (tab === 'folder' && !creatingFolder && chatId) {
      if (key.upArrow) {
        setFolderIdx((i) => Math.max(0, i - 1));
      } else if (key.downArrow) {
        setFolderIdx((i) => Math.min(Math.max(0, folderOptions.length - 1), i + 1));
      } else if (input === 'n') {
        setCreatingFolder(true);
      } else if (key.return) {
        const chosen = folderOptions[safeFolderIdx];
        if (chosen) {
          moveToOption(chosen);
        }
      }
    }
  });

  useMouse((evt) => {
    const inside =
      evt.x >= originX &&
      evt.x < originX + width &&
      evt.y >= originY &&
      evt.y < originY + height;
    if (!inside) {
      if (evt.action === 'press' && evt.button === 0) onClose();
      return;
    }
    if (tab === 'folder' && !creatingFolder) {
      if (evt.action === 'wheel_up') {
        setFolderIdx((i) => Math.max(0, i - 1));
        return;
      }
      if (evt.action === 'wheel_down') {
        setFolderIdx((i) => Math.min(Math.max(0, folderOptions.length - 1), i + 1));
        return;
      }
    }
    if (evt.action === 'press' && evt.button === 0 && chatId) {
      const contentY = evt.y - originY - 4;
      const localX = evt.x - originX - 2;
      if (contentY === 0) {
        const tagsLen = `[1] Tags (${tags.length})`.length;
        setTab(localX <= tagsLen ? 'tags' : 'folder');
        return;
      }
      if (tab === 'folder' && !creatingFolder) {
        const itemIdx = contentY - 2;
        if (itemIdx >= 0 && itemIdx < visibleFolders.length) {
          const target = folderStart + itemIdx;
          setFolderIdx(target);
          moveToOption(folderOptions[target]!);
        }
      }
    }
  });

  const modalInner = Math.max(20, width - 4);
  const maxFolderRows = Math.max(2, height - 10 - (status ? 2 : 0));
  const folderStart = Math.max(
    0,
    Math.min(safeFolderIdx - Math.floor(maxFolderRows / 2), folderOptions.length - maxFolderRows),
  );
  const visibleFolders = folderOptions.slice(folderStart, folderStart + maxFolderRows);

  if (isTemporary) {
    return (
      <ModalFrame title="Chat Tags & Folder" width={width} height={height}>
        <Text dimColor wrap="truncate-end">
          Temporary chats are not saved on the server and cannot be tagged or moved to a folder.
        </Text>
      </ModalFrame>
    );
  }

  if (!chatId) {
    return (
      <ModalFrame title="Chat Tags & Folder" width={width} height={height}>
        <Text dimColor wrap="truncate-end">
          Send a message first to create the chat before tagging or moving it.
        </Text>
      </ModalFrame>
    );
  }

  return (
    <ModalFrame
      title="Chat Tags & Folder"
      subtitle="Tab: switch tab"
      footer={tab === 'folder' ? 'Enter/Click: move  n: new folder  Esc: close' : 'Enter: add tag  Esc: close'}
      width={width}
      height={height}
    >
      <Box gap={2} marginBottom={1} width={modalInner} height={1} flexShrink={0}>
        <Text bold={tab === 'tags'} color={tab === 'tags' ? 'cyan' : 'gray'} wrap="truncate-end">
          [1] Tags ({tags.length})
        </Text>
        <Text bold={tab === 'folder'} color={tab === 'folder' ? 'cyan' : 'gray'} wrap="truncate-end">
          [2] Folder
        </Text>
      </Box>

      {tab === 'tags' ? (
        <Box flexDirection="column" gap={1} width={modalInner}>
          <Box gap={1} width={modalInner} height={1}>
            <Text>Tags:</Text>
            {tags.length === 0 ? (
              <Text dimColor>(none)</Text>
            ) : (
              <Text color="cyan" wrap="truncate-end">
                {tags.map((t) => `#${t.name}`).join(' ')}
              </Text>
            )}
          </Box>
          <Box width={modalInner} height={1}>
            <Text color="yellow">Add tag: </Text>
            <Box width={Math.max(8, modalInner - 9)} height={1}>
              <TextInput
                value={newTag}
                onChange={setNewTag}
                onSubmit={(val) => {
                  const name = val.trim();
                  if (!name) return;
                  void client
                    .addChatTag(chatId, name)
                    .then((updated) => {
                      setTags(updated);
                      setNewTag('');
                      onUpdated();
                    })
                    .catch((err: unknown) =>
                      setStatus(err instanceof Error ? err.message : 'Failed to add tag'),
                    );
                }}
                placeholder="tag-name"
                focus
                maxWidth={Math.max(8, modalInner - 9)}
              />
            </Box>
          </Box>
        </Box>
      ) : creatingFolder ? (
        <Box width={modalInner} height={1}>
          <Text color="yellow">New folder: </Text>
          <Box width={Math.max(8, modalInner - 12)} height={1}>
            <TextInput
              value={newFolderName}
              onChange={setNewFolderName}
              onSubmit={(val) => {
                const name = val.trim();
                if (!name) {
                  setCreatingFolder(false);
                  return;
                }
                let createdFolder: FolderItem | undefined;
                void client
                  .createFolder(name)
                  .then((created) => {
                    createdFolder = created;
                    return client.moveChatToFolder(chatId, created.id);
                  })
                  .then(() => {
                    setCreatingFolder(false);
                    setNewFolderName('');
                    setStatus(`Created and moved to "${name}"`);
                    onUpdated(createdFolder?.id ?? null, createdFolder);
                  })
                  .catch((err: unknown) =>
                    setStatus(err instanceof Error ? err.message : 'Failed to create folder'),
                  );
              }}
              focus
              maxWidth={Math.max(8, modalInner - 12)}
            />
          </Box>
        </Box>
      ) : (
        <Box flexDirection="column" width={modalInner}>
          {visibleFolders.map((f, i) => {
            const actual = folderStart + i;
            const active = actual === safeFolderIdx;
            const current = (currentFolderId ?? null) === f.id;
            return (
              <Box key={f.id ?? 'root'} width={modalInner} height={1} flexShrink={0}>
                <Text
                  inverse={active}
                  color={current ? 'green' : undefined}
                  wrap="truncate-end"
                >
                  {current ? '* ' : '  '}
                  {f.name}
                </Text>
              </Box>
            );
          })}
        </Box>
      )}

      {status && (
        <Box marginTop={1} width={modalInner} height={1} flexShrink={0}>
          <Text color="yellow" wrap="truncate-end">
            {status}
          </Text>
        </Box>
      )}
    </ModalFrame>
  );
}
