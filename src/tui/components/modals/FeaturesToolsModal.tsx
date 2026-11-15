import React, { useEffect, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import type { OpenWebUIClient } from '../../../api/client.js';
import type { ChatFeatures, ToolItem } from '../../../api/types.js';
import { ModalFrame } from './ModalFrame.js';

export interface FeaturesToolsModalProps {
  client: OpenWebUIClient;
  features: ChatFeatures;
  selectedToolIds: string[];
  width: number;
  height: number;
  onToggleFeature: (key: keyof ChatFeatures) => void;
  onToggleTool: (toolId: string) => void;
  onClose: () => void;
}

const FEATURE_ITEMS: Array<{ key: keyof ChatFeatures; label: string }> = [
  { key: 'web_search', label: 'Web Search' },
  { key: 'code_interpreter', label: 'Code Interpreter' },
  { key: 'image_generation', label: 'Image Generation' },
  { key: 'memory', label: 'Memory Injection' },
];

export function FeaturesToolsModal({
  client,
  features,
  selectedToolIds,
  width,
  height,
  onToggleFeature,
  onToggleTool,
  onClose,
}: FeaturesToolsModalProps): React.JSX.Element {
  const [tools, setTools] = useState<ToolItem[]>([]);
  const [idx, setIdx] = useState(0);

  useEffect(() => {
    void client
      .listTools()
      .then(setTools)
      .catch(() => setTools([]));
  }, [client]);

  const totalItems = FEATURE_ITEMS.length + tools.length;
  const safeIdx = Math.min(idx, Math.max(0, totalItems - 1));

  useInput((input, key) => {
    if (key.escape) {
      onClose();
      return;
    }
    if (key.upArrow || input === 'k') {
      setIdx((i) => Math.max(0, i - 1));
    } else if (key.downArrow || input === 'j') {
      setIdx((i) => Math.min(Math.max(0, totalItems - 1), i + 1));
    } else if (key.return || input === ' ') {
      if (safeIdx < FEATURE_ITEMS.length) {
        onToggleFeature(FEATURE_ITEMS[safeIdx]!.key);
      } else {
        const tool = tools[safeIdx - FEATURE_ITEMS.length];
        if (tool) {
          onToggleTool(tool.id);
        }
      }
    }
  });

  return (
    <ModalFrame
      title="Features & Server Tools"
      footer="Space/Enter: toggle  Esc: close"
      width={width}
      height={height}
    >
      <Text bold color="cyan">
        Built-in Features
      </Text>
      {FEATURE_ITEMS.map((item, i) => {
        const active = i === safeIdx;
        const enabled = Boolean(features[item.key]);
        return (
          <Text key={item.key} inverse={active} color={enabled ? 'green' : undefined}>
            {enabled ? '[x] ' : '[ ] '}
            {item.label}
          </Text>
        );
      })}

      <Box marginTop={1}>
        <Text bold color="cyan">
          Tools & MCP Servers ({tools.length})
        </Text>
      </Box>
      {tools.length === 0 ? (
        <Text dimColor>No configured tools available</Text>
      ) : (
        tools.map((tool, i) => {
          const itemIdx = FEATURE_ITEMS.length + i;
          const active = itemIdx === safeIdx;
          const enabled = selectedToolIds.includes(tool.id);
          return (
            <Text key={tool.id} inverse={active} color={enabled ? 'green' : undefined}>
              {enabled ? '[x] ' : '[ ] '}
              {tool.name} ({tool.id})
            </Text>
          );
        })
      )}
    </ModalFrame>
  );
}
