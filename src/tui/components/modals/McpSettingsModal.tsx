import React, { useEffect, useRef, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import { loadMcpSettings, setMcpToolEnabled } from '../../../config/store.js';
import type { McpSettings, McpToolCategory } from '../../../config/types.js';
import { useMouse } from '../../utils/useMouse.js';
import { ModalFrame } from './ModalFrame.js';

const TOOL_OPTIONS: { category: McpToolCategory; label: string; description: string }[] = [
  { category: 'knowledge', label: 'Knowledge', description: 'Allow agents to find and read knowledge files.' },
  { category: 'chat', label: 'Chat', description: 'Allow agents to search and read saved chats.' },
  { category: 'notes', label: 'Notes', description: 'Allow agents to find notes and read their pages.' },
  { category: 'memories', label: 'Memories', description: 'Allow agents to find and read saved memories.' },
];

interface McpSettingsModalProps {
  width: number;
  height: number;
  originX: number;
  originY: number;
  onClose: () => void;
}

export function McpSettingsModal({
  width,
  height,
  originX,
  originY,
  onClose,
}: McpSettingsModalProps): React.JSX.Element {
  const [settings, setSettings] = useState<McpSettings | null>(null);
  const [selected, setSelected] = useState(0);
  const [error, setError] = useState<string>();
  const saving = useRef(false);

  useEffect(() => {
    let active = true;
    void loadMcpSettings().then(
      (loaded) => { if (active) setSettings(loaded); },
      () => { if (active) setError('Could not load MCP settings.'); },
    );
    return () => { active = false; };
  }, []);

  async function toggle(index: number): Promise<void> {
    const option = TOOL_OPTIONS[index];
    if (!option || !settings || saving.current) return;
    saving.current = true;
    setError(undefined);
    try {
      setSettings(await setMcpToolEnabled(option.category, !settings[option.category]));
    } catch {
      setError('Could not save MCP settings.');
    } finally {
      saving.current = false;
    }
  }

  useInput((input, key) => {
    if (key.escape) {
      onClose();
    } else if (key.upArrow || input === 'k') {
      setSelected((index) => Math.max(0, index - 1));
    } else if (key.downArrow || input === 'j') {
      setSelected((index) => Math.min(TOOL_OPTIONS.length - 1, index + 1));
    } else if (key.return || input === ' ') {
      void toggle(selected);
    }
  });

  useMouse((event) => {
    if (event.action !== 'press' || event.button !== 0) return;
    if (event.x < originX || event.x >= originX + width ||
        event.y < originY || event.y >= originY + height) {
      onClose();
      return;
    }
    const index = event.y - originY - 4;
    if (TOOL_OPTIONS[index]) {
      setSelected(index);
      void toggle(index);
    }
  });

  return (
    <ModalFrame
      title="MCP Settings"
      footer={`${TOOL_OPTIONS.length > 1 ? '↑/↓: move  ' : ''}Enter/Click: toggle  Esc: close`}
      width={width}
      height={height}
    >
      {settings ? (
        <>
          {TOOL_OPTIONS.map(({ category, label, description }, index) => (
            <Box key={category} height={1} flexShrink={0}>
              <Box width={14} flexShrink={0}>
                <Text inverse={selected === index} color={settings[category] ? 'green' : undefined}>
                  {settings[category] ? '[x] ' : '[ ] '}{label}
                </Text>
              </Box>
              <Box flexShrink={1}>
                <Text dimColor wrap="truncate-end">{description}</Text>
              </Box>
            </Box>
          ))}
          <Text dimColor>Reconnect MCP clients to apply changes.</Text>
        </>
      ) : !error && <Text dimColor>Loading MCP settings...</Text>}
      {error && <Text color="yellow">{error}</Text>}
    </ModalFrame>
  );
}
