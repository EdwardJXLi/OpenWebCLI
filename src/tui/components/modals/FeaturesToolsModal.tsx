import React, { useEffect, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import type { OpenWebUIClient } from '../../../api/client.js';
import { getModelCapabilities, isModelCapabilityEnabled } from '../../../api/modelDefaults.js';
import type {
  ChatFeatures,
  OpenWebUIModel,
  ServerConfig,
  ToolItem,
} from '../../../api/types.js';
import { ModalFrame } from './ModalFrame.js';

export interface FeaturesToolsModalProps {
  client: OpenWebUIClient;
  features: ChatFeatures;
  selectedToolIds: string[];
  selectedModel?: OpenWebUIModel;
  serverConfig?: ServerConfig | null;
  functionCalling?: string;
  width: number;
  height: number;
  onToggleFeature: (key: keyof ChatFeatures) => void;
  onToggleTool: (toolId: string) => void;
  onCycleFunctionCalling?: () => void;
  onClose: () => void;
}

const FEATURE_ITEMS: Array<{
  key: keyof ChatFeatures;
  label: string;
  serverFlag?: keyof NonNullable<ServerConfig['features']>;
}> = [
  { key: 'web_search', label: 'Web Search', serverFlag: 'enable_web_search' },
  { key: 'code_interpreter', label: 'Code Interpreter', serverFlag: 'enable_code_interpreter' },
  { key: 'image_generation', label: 'Image Generation', serverFlag: 'enable_image_generation' },
  { key: 'memory', label: 'Memory Injection', serverFlag: 'enable_memories' },
];

export function FeaturesToolsModal({
  client,
  features,
  selectedToolIds,
  selectedModel,
  serverConfig,
  functionCalling = 'native',
  width,
  height,
  onToggleFeature,
  onToggleTool,
  onCycleFunctionCalling,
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

  const hasModeRow = Boolean(onCycleFunctionCalling);
  const modeOffset = hasModeRow ? 1 : 0;
  const totalItems = FEATURE_ITEMS.length + modeOffset + tools.length;
  const safeIdx = Math.min(idx, Math.max(0, totalItems - 1));

  const caps = getModelCapabilities(selectedModel);
  const activeCaps = Object.entries(caps)
    .filter(([, enabled]) => enabled)
    .map(([name]) => name);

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
      } else if (hasModeRow && safeIdx === FEATURE_ITEMS.length) {
        onCycleFunctionCalling?.();
      } else {
        const tool = tools[safeIdx - FEATURE_ITEMS.length - modeOffset];
        if (tool) {
          onToggleTool(tool.id);
        }
      }
    }
  });

  return (
    <ModalFrame
      title="Features, Capabilities & Tools"
      subtitle={selectedModel?.id}
      footer="Space/Enter: toggle  Esc: close"
      width={width}
      height={height}
    >
      {selectedModel && (
        <Box marginBottom={1}>
          <Text dimColor wrap="truncate-end">
            Model caps:{' '}
            {activeCaps.length > 0 ? activeCaps.join(', ') : 'default (all enabled)'}
          </Text>
        </Box>
      )}

      <Text bold color="cyan">
        Built-in Features
      </Text>
      {FEATURE_ITEMS.map((item, i) => {
        const active = i === safeIdx;
        const enabled = Boolean(features[item.key]);
        const capOk = isModelCapabilityEnabled(selectedModel, String(item.key), true);
        const serverOk = item.serverFlag
          ? (serverConfig?.features?.[item.serverFlag] ?? true) !== false
          : true;
        const note = !serverOk
          ? ' [disabled on server]'
          : !capOk
            ? ' [disabled on model]'
            : '';

        return (
          <Text
            key={item.key}
            inverse={active}
            color={!capOk || !serverOk ? 'gray' : enabled ? 'green' : undefined}
          >
            {enabled ? '[x] ' : '[ ] '}
            {item.label}
            {note}
          </Text>
        );
      })}

      {hasModeRow && (
        <Box marginTop={1}>
          <Text
            inverse={safeIdx === FEATURE_ITEMS.length}
            color="yellow"
          >
            {'Tool Calling Mode: '}
            <Text bold>{functionCalling}</Text>
            <Text dimColor> (native = agentic tools, legacy = forced RAG web search)</Text>
          </Text>
        </Box>
      )}

      <Box marginTop={1}>
        <Text bold color="cyan">
          Tools &amp; MCP Servers ({tools.length})
        </Text>
      </Box>
      {tools.length === 0 ? (
        <Text dimColor>No configured tools available</Text>
      ) : (
        tools.map((tool, i) => {
          const itemIdx = FEATURE_ITEMS.length + modeOffset + i;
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
