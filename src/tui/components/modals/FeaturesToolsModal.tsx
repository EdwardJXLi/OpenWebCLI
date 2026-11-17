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
  const functionCallingNote =
    functionCalling === 'default' && modelFunctionCalling
      ? ` (model default: ${modelFunctionCalling})`
      : '';
  type Row = { key: string; itemIndex?: number; label?: string; heading?: boolean };
  const rows: Row[] = [
    ...(selectedModel ? [{ key: 'caps', label: `Caps: ${Object.entries(caps)
      .filter(([, enabled]) => enabled).map(([name]) => name).join(', ') || 'default (all enabled)'}` }] : []),
    { key: 'features', label: 'Built-in Features', heading: true },
    ...FEATURE_ITEMS.map((item, i) => ({ key: item.key, itemIndex: i })),
    ...(hasModeRow ? [{ key: 'mode', itemIndex: FEATURE_ITEMS.length }] : []),
    { key: 'tools', label: `Tools & MCP Servers (${loadedTools.length})${refreshing ? ' loading…' : ''}`, heading: true },
    ...loadedTools.map((tool, i) => ({ key: `tool:${tool.id}`, itemIndex: FEATURE_ITEMS.length + modeOffset + i })),
    ...(tools === null || loadedTools.length === 0 ? [{ key: 'empty', label: tools === null ? 'Loading tools...' : 'No configured tools available' }] : []),
  ];
  const viewportRows = Math.max(1, height - 8);
  const selectedRow = Math.max(0, rows.findIndex((row) => row.itemIndex === safeIdx));
  const start = Math.max(0, Math.min(selectedRow - Math.floor(viewportRows / 2), rows.length - viewportRows));
  const visibleRows = rows.slice(start, start + viewportRows);

  useMouse((evt) => {
    const inside =
      evt.x >= originX && evt.x < originX + width &&
      evt.y >= originY && evt.y < originY + height;
    if (!inside) {
      if (evt.action === 'press' && evt.button === 0) onClose();
      return;
    }
    if (evt.action === 'wheel_up') {
      setIdx((i) => Math.max(0, i - 1));
    } else if (evt.action === 'wheel_down') {
      setIdx((i) => Math.min(Math.max(0, totalItems - 1), i + 1));
    } else if (evt.action === 'press' && evt.button === 0) {
      const itemIndex = visibleRows[evt.y - originY - 4]?.itemIndex;
      if (itemIndex !== undefined) {
        setIdx(itemIndex);
        toggleIndex(itemIndex);
      }
    }
  });

  return (
    <ModalFrame
      title="Features & Tools"
      subtitle={selectedModel?.id}
      footer="↑/↓: move  Enter/Click: toggle  m: mode  r: refresh  Esc: close"
      width={width}
      height={height}
    >
      {visibleRows.map((row) => {
        let content: React.ReactNode;
        if (row.itemIndex === undefined) {
          content = <Text bold={row.heading} color={row.heading ? 'cyan' : undefined} dimColor={!row.heading} wrap="truncate-end">{row.label}</Text>;
        } else if (row.itemIndex < FEATURE_ITEMS.length) {
          const item = FEATURE_ITEMS[row.itemIndex]!;
          const enabled = Boolean(features[item.key]);
          const available = availability[item.key];
          const note = !isModelCapabilityEnabled(selectedModel, String(item.key), true)
            ? ' [model off]'
            : serverFeatures?.[item.serverFlag] === false ? ' [server off]'
            : !available ? ' [permission off]'
            : item.key === 'web_search' && webSearchForAllChats ? ' [default: all chats]' : '';
          content = (
            <Text inverse={row.itemIndex === safeIdx} color={!available ? 'gray' : enabled ? 'green' : undefined} wrap="truncate-end">
              {enabled ? '[x] ' : '[ ] '}{item.label}{note}
            </Text>
          );
        } else if (hasModeRow && row.itemIndex === FEATURE_ITEMS.length) {
          content = (
            <Text inverse={row.itemIndex === safeIdx} color="yellow" wrap="truncate-end">
              Function Calling: <Text bold>{functionCalling}</Text><Text dimColor>{functionCallingNote}</Text>
            </Text>
          );
        } else {
          const tool = loadedTools[row.itemIndex - FEATURE_ITEMS.length - modeOffset]!;
          const enabled = selectedToolIds.includes(tool.id);
          const available = isToolIdAvailable(tool.id, { serverConfig });
          const needsAuth = tool.id.startsWith('server:mcp:') && tool.authenticated === false;
          content = (
            <Text inverse={row.itemIndex === safeIdx} color={!available ? 'gray' : needsAuth ? 'yellow' : enabled ? 'green' : undefined} wrap="truncate-end">
              {enabled ? '[x] ' : '[ ] '}{tool.name} ({tool.id}) [{toolLabel(tool)}]{toolNote(tool)}
            </Text>
          );
        }
        return <Box key={row.key} width={modalInner} height={1} flexShrink={0}>{content}</Box>;
      })}
    </ModalFrame>
  );
}
