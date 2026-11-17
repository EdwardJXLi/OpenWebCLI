import React, { useEffect, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import type { OpenWebUIClient } from '../../../api/client.js';
import type { MemoryItem } from '../../../api/types.js';
import { useMouse } from '../../utils/useMouse.js';
import { TextInput } from '../TextInput.js';
import { ModalFrame } from './ModalFrame.js';

export interface MemoriesModalProps {
  client: OpenWebUIClient;
  width: number;
  height: number;
  originX?: number;
  originY?: number;
  onClose: () => void;
}

export function MemoriesModal({
  client,
  width,
  height,
  originX = 1,
  originY = 1,
  onClose,
}: MemoriesModalProps): React.JSX.Element {
  const [memories, setMemories] = useState<MemoryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [idx, setIdx] = useState(0);
  const [mode, setMode] = useState<'list' | 'add' | 'edit'>('list');
  const [draft, setDraft] = useState('');
  const [status, setStatus] = useState<string | null>(null);

  const reload = async () => {
    try {
      setMemories(await client.listMemories());
    } catch (err) {
      setStatus(err instanceof Error ? err.message : 'Failed to load memories');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void reload();
  }, []);

  const safeIdx = Math.min(idx, Math.max(0, memories.length - 1));
  const maxRows = Math.max(2, height - 8 - (status ? 2 : 0));
  const start = Math.max(0, Math.min(safeIdx - Math.floor(maxRows / 2), memories.length - maxRows));

  useInput((input, key) => {
    if (key.escape) {
      if (mode !== 'list') {
        setMode('list');
        setDraft('');
      } else {
        onClose();
      }
      return;
    }

    if (mode !== 'list') {
      return;
    }

    if (key.upArrow || input === 'k') {
      setIdx((i) => Math.max(0, i - 1));
    } else if (key.downArrow || input === 'j') {
      setIdx((i) => Math.min(Math.max(0, memories.length - 1), i + 1));
    } else if (input === 'a') {
      setDraft('');
      setMode('add');
    } else if (input === 'e' && memories[safeIdx]) {
      setDraft(memories[safeIdx]!.content);
      setMode('edit');
    } else if (input === 'd' && memories[safeIdx]) {
      const target = memories[safeIdx]!;
      void client
        .deleteMemory(target.id)
        .then(() => reload())
        .catch((err: unknown) =>
          setStatus(err instanceof Error ? err.message : 'Delete failed'),
        );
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
    if (mode !== 'list') return;
    if (evt.action === 'wheel_up') {
      setIdx((i) => Math.max(0, i - 1));
    } else if (evt.action === 'wheel_down') {
      setIdx((i) => Math.min(Math.max(0, memories.length - 1), i + 1));
    } else if (evt.action === 'press' && evt.button === 0) {
      const contentY = evt.y - originY - 4;
      if (contentY >= 0 && contentY < maxRows && start + contentY < memories.length) {
        setIdx(start + contentY);
      }
    }
  });

  const handleSubmit = async (val: string) => {
    const trimmed = val.trim();
    if (!trimmed) {
      setMode('list');
      return;
    }
    try {
      if (mode === 'add') {
        await client.addMemory(trimmed);
      } else if (mode === 'edit' && memories[safeIdx]) {
        await client.updateMemory(memories[safeIdx]!.id, trimmed);
      }
      setMode('list');
      setDraft('');
      await reload();
    } catch (err) {
      setStatus(err instanceof Error ? err.message : 'Save failed');
    }
  };

  const modalInner = Math.max(20, width - 4);

  return (
    <ModalFrame
      title="User Memories"
      footer="a:add  e:edit  d:delete  Esc:close"
      width={width}
      height={height}
    >
      {mode === 'list' ? (
        memories.length === 0 ? (
          <Box width={modalInner} height={1} flexShrink={0}>
            <Text dimColor wrap="truncate-end">{loading ? 'Loading memories...' : 'No saved memories. Press "a" to add one.'}</Text>
          </Box>
        ) : (
          memories.slice(start, start + maxRows).map((m, i) => {
            const active = start + i === safeIdx;
            return (
              <Box key={m.id} width={modalInner} height={1} flexShrink={0}>
                <Text inverse={active} wrap="truncate-end">
                  {active ? '> ' : '  '}
                  {m.content}
                </Text>
              </Box>
            );
          })
        )
      ) : (
        <Box flexDirection="column" gap={1} width={modalInner}>
          <Text wrap="truncate-end">{mode === 'add' ? 'New memory:' : 'Edit memory:'}</Text>
          <Box borderStyle="single" borderColor="cyan" paddingX={1} width={modalInner} height={3}>
            <TextInput
              value={draft}
              onChange={setDraft}
              onSubmit={(v) => void handleSubmit(v)}
              focus
              maxWidth={Math.max(10, modalInner - 4)}
            />
          </Box>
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
