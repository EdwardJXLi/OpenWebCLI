import React, { useMemo, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import { TextInput } from '../TextInput.js';
import { ModalFrame } from './ModalFrame.js';

export interface PaletteCommand {
  id: string;
  label: string;
  shortcut?: string;
}

export interface CommandPaletteModalProps {
  commands: PaletteCommand[];
  width: number;
  height: number;
  onSelect: (id: string) => void;
  onClose: () => void;
}

export function CommandPaletteModal({
  commands,
  width,
  height,
  onSelect,
  onClose,
}: CommandPaletteModalProps): React.JSX.Element {
  const [query, setQuery] = useState('');
  const [idx, setIdx] = useState(0);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return commands;
    return commands.filter(
      (c) =>
        c.label.toLowerCase().includes(q) || c.id.toLowerCase().includes(q),
    );
  }, [commands, query]);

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
      onSelect(filtered[safeIdx]!.id);
    }
  });

  const maxRows = Math.max(4, height - 7);
  const start = Math.max(0, Math.min(safeIdx - Math.floor(maxRows / 2), filtered.length - maxRows));
  const visible = filtered.slice(start, start + maxRows);

  return (
    <ModalFrame
      title="Command Palette"
      footer="Up/Down: move  Enter: run  Esc: close"
      width={width}
      height={height}
    >
      <Box marginBottom={1}>
        <Text color="yellow">&gt; </Text>
        <TextInput
          value={query}
          onChange={(val) => {
            setQuery(val);
            setIdx(0);
          }}
          placeholder="Filter commands..."
          focus
        />
      </Box>

      {visible.length === 0 ? (
        <Text dimColor>No matching commands</Text>
      ) : (
        visible.map((cmd, i) => {
          const actual = start + i;
          const active = actual === safeIdx;
          return (
            <Box key={cmd.id} justifyContent="space-between">
              <Text inverse={active}>
                {active ? '> ' : '  '}
                {cmd.label}
              </Text>
              {cmd.shortcut && <Text dimColor>{cmd.shortcut}</Text>}
            </Box>
          );
        })
      )}
    </ModalFrame>
  );
}
