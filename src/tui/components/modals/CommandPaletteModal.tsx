import React, { useMemo, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import { useMouse } from '../../utils/useMouse.js';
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
  originX?: number;
  originY?: number;
  onSelect: (id: string) => void;
  onClose: () => void;
}

export function CommandPaletteModal({
  commands,
  width,
  height,
  originX = 1,
  originY = 1,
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
      onSelect(filtered[safeIdx]!.id);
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
          onSelect(chosen.id);
        }
      }
    }
  });

  const modalInner = Math.max(20, width - 4);

  return (
    <ModalFrame
      title="Command Palette"
      footer="↑/↓: move  Enter/Click: run  Esc: close"
      width={width}
      height={height}
    >
      <Box marginBottom={1} width={modalInner} height={1} flexShrink={0}>
        <Text color="yellow">&gt; </Text>
        <Box width={Math.max(10, modalInner - 2)} height={1}>
          <TextInput
            value={query}
            onChange={(val) => {
              setQuery(val);
              setIdx(0);
            }}
            placeholder="Filter commands..."
            focus
            maxWidth={Math.max(10, modalInner - 2)}
          />
        </Box>
      </Box>

      {visible.length === 0 ? (
        <Box width={modalInner} height={1} flexShrink={0}>
          <Text dimColor wrap="truncate-end">No matching commands</Text>
        </Box>
      ) : (
        visible.map((cmd, i) => {
          const actual = start + i;
          const active = actual === safeIdx;
          const shortcutLen = cmd.shortcut ? cmd.shortcut.length + 2 : 0;
          const labelWidth = Math.max(10, modalInner - shortcutLen);
          return (
            <Box key={cmd.id} justifyContent="space-between" width={modalInner} height={1} flexShrink={0}>
              <Box width={labelWidth} height={1}>
                <Text inverse={active} wrap="truncate-end">
                  {active ? '> ' : '  '}
                  {cmd.label}
                </Text>
              </Box>
              {cmd.shortcut && <Text dimColor>{cmd.shortcut}</Text>}
            </Box>
          );
        })
      )}
    </ModalFrame>
  );
}
