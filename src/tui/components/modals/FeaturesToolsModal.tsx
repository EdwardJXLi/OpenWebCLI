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
import { useMouse } from '../../utils/useMouse.js';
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
  originX?: number;
  originY?: number;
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
  originX = 1,
  originY = 1,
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

  const toggleIndex = (targetIdx: number) => {
    if (targetIdx < FEATURE_ITEMS.length) {
      onToggleFeature(FEATURE_ITEMS[targetIdx]!.key);
    } else if (hasModeRow && targetIdx === FEATURE_ITEMS.length) {
      onCycleFunctionCalling?.();
    } else {
      const tool = tools[targetIdx - FEATURE_ITEMS.length - modeOffset];
      if (tool) {
        onToggleTool(tool.id);
      }
    }
  };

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
      toggleIndex(safeIdx);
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
      return;
    }
    if (evt.action === 'wheel_down') {
      setIdx((i) => Math.min(Math.max(0, totalItems - 1), i + 1));
      return;
    }
    if (evt.action === 'press' && evt.button === 0) {
      const contentY = evt.y - originY - 4;
      const base = selectedModel ? 2 : 0;
      const featureStart = base + 1;
      if (contentY >= featureStart && contentY < featureStart + FEATURE_ITEMS.length) {
        const target = contentY - featureStart;
        setIdx(target);
        toggleIndex(target);
        return;
      }
      if (hasModeRow && contentY === featureStart + FEATURE_ITEMS.length + 1) {
        setIdx(FEATURE_ITEMS.length);
        toggleIndex(FEATURE_ITEMS.length);
        return;
      }
      const toolsHeadingY =
        featureStart + FEATURE_ITEMS.length + (hasModeRow ? 3 : 1);
      const toolIdx = contentY - (toolsHeadingY + 1);
      if (toolIdx >= 0 && toolIdx < visibleTools.length) {
        const target = FEATURE_ITEMS.length + modeOffset + toolStart + toolIdx;
        setIdx(target);
        toggleIndex(target);
      }
    }
  });

  const modalInner = Math.max(20, width - 4);
  const overheadRows = (selectedModel ? 2 : 0) + 1 + FEATURE_ITEMS.length + (hasModeRow ? 2 : 0) + 2;
  const maxToolRows = Math.max(2, height - 6 - overheadRows);
  const selectedToolOffset = Math.max(0, safeIdx - FEATURE_ITEMS.length - modeOffset);
  const toolStart = Math.max(
    0,
    Math.min(selectedToolOffset - Math.floor(maxToolRows / 2), tools.length - maxToolRows),
  );
  const visibleTools = tools.slice(toolStart, toolStart + maxToolRows);

  return (
    <ModalFrame
      title="Features & Tools"
      subtitle={selectedModel?.id}
      footer="Space/Enter/Click: toggle  Esc: close"
      width={width}
      height={height}
    >
      {selectedModel && (
        <Box marginBottom={1} width={modalInner} height={1}>
          <Text dimColor wrap="truncate-end">
            Caps:{' '}
            {activeCaps.length > 0 ? activeCaps.join(', ') : 'default (all enabled)'}
          </Text>
        </Box>
      )}

      <Text bold color="cyan" wrap="truncate-end">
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
          ? ' [server off]'
          : !capOk
            ? ' [model off]'
            : '';

        return (
          <Text
            key={item.key}
            inverse={active}
            color={!capOk || !serverOk ? 'gray' : enabled ? 'green' : undefined}
            wrap="truncate-end"
          >
            {enabled ? '[x] ' : '[ ] '}
            {item.label}
            {note}
          </Text>
        );
      })}

      {hasModeRow && (
        <Box marginTop={1} width={modalInner} height={1}>
          <Text
            inverse={safeIdx === FEATURE_ITEMS.length}
            color="yellow"
            wrap="truncate-end"
          >
            {'Tool Mode: '}
            <Text bold>{functionCalling}</Text>
            <Text dimColor> (native=agentic, legacy=RAG)</Text>
          </Text>
        </Box>
      )}

      <Box marginTop={1} width={modalInner} height={1}>
        <Text bold color="cyan" wrap="truncate-end">
          Tools &amp; MCP Servers ({tools.length})
        </Text>
      </Box>
      {tools.length === 0 ? (
        <Text dimColor wrap="truncate-end">No configured tools available</Text>
      ) : (
        visibleTools.map((tool, i) => {
          const itemIdx = FEATURE_ITEMS.length + modeOffset + toolStart + i;
          const active = itemIdx === safeIdx;
          const enabled = selectedToolIds.includes(tool.id);
          return (
            <Text
              key={tool.id}
              inverse={active}
              color={enabled ? 'green' : undefined}
              wrap="truncate-end"
            >
              {enabled ? '[x] ' : '[ ] '}
              {tool.name} ({tool.id})
            </Text>
          );
        })
      )}
    </ModalFrame>
  );
}
