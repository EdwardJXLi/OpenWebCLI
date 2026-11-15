import React, { useEffect, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import {
  getFeatureAvailability,
  isModelCapabilityEnabled,
  isToolIdAvailable,
  type FeatureKey,
} from '../../../api/modelDefaults.js';
import type {
  ChatFeatures,
  OpenWebUIModel,
  ServerConfig,
  SessionUser,
  ToolItem,
  UserSettings,
} from '../../../api/types.js';
import { useMouse } from '../../utils/useMouse.js';
import { ModalFrame } from './ModalFrame.js';

export interface FeaturesToolsModalProps {
  features: ChatFeatures;
  selectedToolIds: string[];
  selectedModel?: OpenWebUIModel;
  serverConfig?: ServerConfig | null;
  user?: SessionUser | null;
  userSettings?: UserSettings | null;
  tools: ToolItem[] | null;
  functionCalling?: string;
  modelFunctionCalling?: string;
  width: number;
  height: number;
  originX?: number;
  originY?: number;
  onToggleFeature: (key: keyof ChatFeatures) => void;
  onToggleTool: (toolId: string) => void;
  onCycleFunctionCalling?: () => void;
  onRefreshTools?: () => Promise<ToolItem[]>;
  onConnectTool?: (tool: ToolItem) => void;
  onClose: () => void;
}

const FEATURE_ITEMS: Array<{
  key: FeatureKey;
  label: string;
  serverFlag: keyof NonNullable<ServerConfig['features']>;
}> = [
  { key: 'web_search', label: 'Web Search', serverFlag: 'enable_web_search' },
  { key: 'code_interpreter', label: 'Code Interpreter', serverFlag: 'enable_code_interpreter' },
  { key: 'image_generation', label: 'Image Generation', serverFlag: 'enable_image_generation' },
  { key: 'memory', label: 'Memory Injection', serverFlag: 'enable_memories' },
];

export function FeaturesToolsModal({
  features,
  selectedToolIds,
  selectedModel,
  serverConfig,
  user,
  userSettings,
  tools,
  functionCalling = 'default',
  modelFunctionCalling,
  width,
  height,
  originX = 1,
  originY = 1,
  onToggleFeature,
  onToggleTool,
  onCycleFunctionCalling,
  onRefreshTools,
  onConnectTool,
  onClose,
}: FeaturesToolsModalProps): React.JSX.Element {
  const [idx, setIdx] = useState(0);
  const [refreshing, setRefreshing] = useState(false);

  const loadedTools = tools ?? [];
  const hasModeRow = Boolean(onCycleFunctionCalling);
  const modeOffset = hasModeRow ? 1 : 0;
  const totalItems = FEATURE_ITEMS.length + modeOffset + loadedTools.length;
  const safeIdx = Math.min(idx, Math.max(0, totalItems - 1));

  const availability = getFeatureAvailability({ model: selectedModel, serverConfig, user });
  const caps = selectedModel?.info?.meta?.capabilities ?? {};
  const serverFeatures = serverConfig?.features;
  const webSearchForAllChats = userSettings?.ui?.webSearch === 'always';

  useEffect(() => {
    if (tools === null && onRefreshTools) {
      void onRefreshTools();
    }
  }, [tools, onRefreshTools]);

  const refresh = () => {
    if (!onRefreshTools || refreshing) {
      return;
    }
    setRefreshing(true);
    void onRefreshTools().finally(() => setRefreshing(false));
  };

  const toolNote = (tool: ToolItem): string => {
    if (!isToolIdAvailable(tool.id, { serverConfig })) {
      return ' [server off]';
    }
    if (tool.id.startsWith('server:mcp:') && tool.authenticated === false) {
      return ' [auth required]';
    }
    const specCount = tool.specs?.length ?? 0;
    if (specCount === 0) {
      return '';
    }
    return specCount === 1 ? ' [1 tool]' : ` [${specCount} tools]`;
  };

  const toolLabel = (tool: ToolItem): string => {
    if (tool.id.startsWith('server:mcp:')) {
      return 'MCP';
    }
    if (tool.id.startsWith('server:')) {
      return 'Server';
    }
    return 'Tool';
  };

  const toggleTool = (tool: ToolItem) => {
    if (!isToolIdAvailable(tool.id, { serverConfig })) {
      return;
    }
    if (tool.id.startsWith('server:mcp:') && tool.authenticated === false) {
      onConnectTool?.(tool);
      return;
    }
    onToggleTool(tool.id);
  };

  const toggleIndex = (targetIdx: number) => {
    if (targetIdx < FEATURE_ITEMS.length) {
      const item = FEATURE_ITEMS[targetIdx]!;
      if (availability[item.key]) {
        onToggleFeature(item.key);
      }
    } else if (hasModeRow && targetIdx === FEATURE_ITEMS.length) {
      onCycleFunctionCalling?.();
    } else {
      const tool = loadedTools[targetIdx - FEATURE_ITEMS.length - modeOffset];
      if (tool) {
        toggleTool(tool);
      }
    }
  };

  useInput((input, key) => {
    if (key.escape) {
      onClose();
      return;
    }
    if (input === 'r') {
      refresh();
      return;
    }
    if (input === 'm' && hasModeRow) {
      onCycleFunctionCalling?.();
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

  const modalInner = Math.max(20, width - 4);
  const overheadRows = (selectedModel ? 2 : 0) + 1 + FEATURE_ITEMS.length + (hasModeRow ? 2 : 0) + 2;
  const maxToolRows = Math.max(2, height - 8 - overheadRows);
  const selectedToolOffset = Math.max(0, safeIdx - FEATURE_ITEMS.length - modeOffset);
  const toolStart = Math.max(
    0,
    Math.min(selectedToolOffset - Math.floor(maxToolRows / 2), loadedTools.length - maxToolRows),
  );
  const visibleTools = loadedTools.slice(toolStart, toolStart + maxToolRows);
  const functionCallingNote =
    functionCalling === 'default' && modelFunctionCalling
      ? ` (model default: ${modelFunctionCalling})`
      : '';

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

  return (
    <ModalFrame
      title="Features & Tools"
      subtitle={selectedModel?.id}
      footer="Enter/Click: toggle  m: mode  r: refresh  Esc: close"
      width={width}
      height={height}
    >
      {selectedModel && (
        <Box marginBottom={1} width={modalInner} height={1} flexShrink={0}>
          <Text dimColor wrap="truncate-end">
            Caps:{' '}
            {Object.entries(caps).some(([, enabled]) => enabled)
              ? Object.entries(caps)
                  .filter(([, enabled]) => enabled)
                  .map(([name]) => name)
                  .join(', ')
              : 'default (all enabled)'}
          </Text>
        </Box>
      )}

      <Box width={modalInner} height={1} flexShrink={0}>
        <Text bold color="cyan" wrap="truncate-end">
          Built-in Features
        </Text>
      </Box>
      {FEATURE_ITEMS.map((item, i) => {
        const active = i === safeIdx;
        const enabled = Boolean(features[item.key]);
        const capOk = isModelCapabilityEnabled(selectedModel, String(item.key), true);
        const serverOk = serverFeatures?.[item.serverFlag] !== false;
        const available = availability[item.key];
        const note = !capOk
          ? ' [model off]'
          : !serverOk
            ? ' [server off]'
            : !available
              ? ' [permission off]'
              : item.key === 'web_search' && webSearchForAllChats
                ? ' [default: all chats]'
                : '';

        return (
          <Box key={item.key} width={modalInner} height={1} flexShrink={0}>
            <Text
              inverse={active}
              color={!available ? 'gray' : enabled ? 'green' : undefined}
              wrap="truncate-end"
            >
              {enabled ? '[x] ' : '[ ] '}
              {item.label}
              {note}
            </Text>
          </Box>
        );
      })}

      {hasModeRow && (
        <Box marginTop={1} width={modalInner} height={1} flexShrink={0}>
          <Text
            inverse={safeIdx === FEATURE_ITEMS.length}
            color="yellow"
            wrap="truncate-end"
          >
            {'Function Calling: '}
            <Text bold>{functionCalling}</Text>
            <Text dimColor>{functionCallingNote}</Text>
          </Text>
        </Box>
      )}

      <Box marginTop={1} width={modalInner} height={1} flexShrink={0}>
        <Text bold color="cyan" wrap="truncate-end">
          Tools &amp; MCP Servers ({loadedTools.length})
          {refreshing ? <Text dimColor> loading…</Text> : null}
        </Text>
      </Box>
      {tools === null ? (
        <Box width={modalInner} height={1} flexShrink={0}>
          <Text dimColor wrap="truncate-end">Loading tools...</Text>
        </Box>
      ) : loadedTools.length === 0 ? (
        <Box width={modalInner} height={1} flexShrink={0}>
          <Text dimColor wrap="truncate-end">No configured tools available</Text>
        </Box>
      ) : (
        visibleTools.map((tool, i) => {
          const itemIdx = FEATURE_ITEMS.length + modeOffset + toolStart + i;
          const active = itemIdx === safeIdx;
          const enabled = selectedToolIds.includes(tool.id);
          const available = isToolIdAvailable(tool.id, { serverConfig });
          const needsAuth =
            tool.id.startsWith('server:mcp:') && tool.authenticated === false;
          return (
            <Box key={tool.id} width={modalInner} height={1} flexShrink={0}>
              <Text
                inverse={active}
                color={!available ? 'gray' : needsAuth ? 'yellow' : enabled ? 'green' : undefined}
                wrap="truncate-end"
              >
                {enabled ? '[x] ' : '[ ] '}
                {tool.name} ({tool.id}) [{toolLabel(tool)}]{toolNote(tool)}
              </Text>
            </Box>
          );
        })
      )}
    </ModalFrame>
  );
}
