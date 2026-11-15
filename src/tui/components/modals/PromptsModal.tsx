import React, { useEffect, useMemo, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import type { OpenWebUIClient } from '../../../api/client.js';
import type { PromptItem } from '../../../api/types.js';
import { TextInput } from '../TextInput.js';
import { ModalFrame } from './ModalFrame.js';

export interface PromptsModalProps {
  client: OpenWebUIClient;
  width: number;
  height: number;
  onApplyPrompt: (content: string) => void;
  onClose: () => void;
}

export function PromptsModal({
  client,
  width,
  height,
  onApplyPrompt,
  onClose,
}: PromptsModalProps): React.JSX.Element {
  const [prompts, setPrompts] = useState<PromptItem[]>([]);
  const [query, setQuery] = useState('');
  const [idx, setIdx] = useState(0);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void (async () => {
      try {
        setPrompts(await client.listPrompts());
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to load prompts');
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

  const maxRows = Math.max(4, height - 8);
  const start = Math.max(0, Math.min(safeIdx - Math.floor(maxRows / 2), filtered.length - maxRows));

  return (
    <ModalFrame
      title="Prompt Templates"
      footer="Enter: insert into composer  Esc: close"
      width={width}
      height={height}
    >
      <Box marginBottom={1}>
        <Text color="yellow">Filter: </Text>
        <TextInput
          value={query}
          onChange={(v) => {
            setQuery(v);
            setIdx(0);
          }}
          placeholder="Search prompt templates..."
          focus
        />
      </Box>

      {error ? (
        <Text color="red">{error}</Text>
      ) : filtered.length === 0 ? (
        <Text dimColor>No prompt templates found</Text>
      ) : (
        filtered.slice(start, start + maxRows).map((p, i) => {
          const active = start + i === safeIdx;
          return (
            <Text key={p.command} inverse={active}>
              {active ? '> ' : '  '}
              {p.command} - {p.title ?? p.name ?? ''}
            </Text>
          );
        })
      )}
    </ModalFrame>
  );
}
