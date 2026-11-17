import React, { useEffect, useMemo, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import type { OpenWebUIClient } from '../../../api/client.js';
import type { PromptItem } from '../../../api/types.js';
import { useMouse } from '../../utils/useMouse.js';
import { TextInput } from '../TextInput.js';
import { ModalFrame } from './ModalFrame.js';

export interface PromptsModalProps {
  client: OpenWebUIClient;
  width: number;
  height: number;
  originX?: number;
  originY?: number;
  onApplyPrompt: (content: string) => void;
  onClose: () => void;
}

export function PromptsModal({
  client,
  width,
  height,
  originX = 1,
  originY = 1,
  onApplyPrompt,
  onClose,
}: PromptsModalProps): React.JSX.Element {
  const [prompts, setPrompts] = useState<PromptItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [idx, setIdx] = useState(0);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void (async () => {
      try {
        setPrompts(await client.listPrompts());
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to load prompts');
      } finally {
        setLoading(false);
      }
    })();
  }, [client]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return prompts;
    return prompts.filter(
      (p) =>
        p.command.toLowerCase().includes(q) ||
        (p.title ?? p.name ?? '').toLowerCase().includes(q),
    );
  }, [prompts, query]);

  const safeIdx = Math.min(idx, Math.max(0, filtered.length - 1));
  const maxRows = Math.max(2, height - 10);
  const start = Math.max(0, Math.min(safeIdx - Math.floor(maxRows / 2), filtered.length - maxRows));
  const visible = filtered.slice(start, start + maxRows);

  useInput((_input, key) => {
    if (key.escape) {
      onClose();
      return;
    }
    if (key.upArrow) {
      setIdx((i) => Math.max(0, i - 1));
      return;
    }
    if (key.downArrow) {
      setIdx((i) => Math.min(Math.max(0, filtered.length - 1), i + 1));
      return;
    }
    if (key.return && filtered[safeIdx]) {
      onApplyPrompt(filtered[safeIdx]!.content);
      onClose();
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
    if (evt.action === 'wheel_up') {
      setIdx((i) => Math.max(0, i - 1));
    } else if (evt.action === 'wheel_down') {
      setIdx((i) => Math.min(Math.max(0, filtered.length - 1), i + 1));
    } else if (evt.action === 'press' && evt.button === 0) {
      const contentY = evt.y - originY - 4;
      const itemIdx = contentY - 2;
      if (itemIdx >= 0 && itemIdx < visible.length) {
        const chosen = visible[itemIdx];
        if (chosen) {
          onApplyPrompt(chosen.content);
          onClose();
        }
      }
    }
  });

  const modalInner = Math.max(20, width - 4);

  return (
    <ModalFrame
      title="Prompt Templates"
      footer="Enter/Click: insert  Esc: close"
      width={width}
      height={height}
    >
      <Box marginBottom={1} width={modalInner} height={1} flexShrink={0}>
        <Text color="yellow">Filter: </Text>
        <Box width={Math.max(10, modalInner - 8)} height={1}>
          <TextInput
            value={query}
            onChange={(v) => {
              setQuery(v);
              setIdx(0);
            }}
            placeholder="Search prompt templates..."
            focus
            maxWidth={Math.max(10, modalInner - 8)}
          />
        </Box>
      </Box>

      {error ? (
        <Box width={modalInner} height={1} flexShrink={0}>
          <Text color="red" wrap="truncate-end">{error}</Text>
        </Box>
      ) : filtered.length === 0 ? (
        <Box width={modalInner} height={1} flexShrink={0}>
          <Text dimColor wrap="truncate-end">{loading ? 'Loading prompts...' : 'No prompt templates found'}</Text>
        </Box>
      ) : (
        visible.map((p, i) => {
          const active = start + i === safeIdx;
          return (
            <Box key={p.command} width={modalInner} height={1} flexShrink={0}>
              <Text inverse={active} wrap="truncate-end">
                {active ? '> ' : '  '}
                {p.command} - {p.title ?? p.name ?? ''}
              </Text>
            </Box>
          );
        })
      )}
    </ModalFrame>
  );
}
