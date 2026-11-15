import React, { useMemo, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import type { ChatParams, OpenWebUIModel } from '../../../api/types.js';
import { useMouse } from '../../utils/useMouse.js';
import { TextInput } from '../TextInput.js';
import { ModalFrame } from './ModalFrame.js';

export interface ModelModalProps {
  models: OpenWebUIModel[];
  selectedModelId?: string;
  systemPrompt: string;
  params: ChatParams;
  initialTab?: 'models' | 'system' | 'params';
  width: number;
  height: number;
  originX?: number;
  originY?: number;
  onSelectModel: (modelId: string) => void;
  onSaveSettings: (systemPrompt: string, params: ChatParams) => void;
  onRefreshModels?: () => Promise<void>;
  onClose: () => void;
}

export function ModelModal({
  models,
  selectedModelId,
  systemPrompt,
  params,
  initialTab = 'models',
  width,
  height,
  originX = 1,
  originY = 1,
  onSelectModel,
  onSaveSettings,
  onRefreshModels,
  onClose,
}: ModelModalProps): React.JSX.Element {
  const [tab, setTab] = useState<'models' | 'system' | 'params'>(initialTab);
  const [query, setQuery] = useState('');
  const [idx, setIdx] = useState(() => {
    const initialIdx = selectedModelId
      ? models.findIndex((m) => m.id === selectedModelId)
      : 0;
    return initialIdx >= 0 ? initialIdx : 0;
  });
  const [refreshing, setRefreshing] = useState(false);

  const [draftSystem, setDraftSystem] = useState(systemPrompt);
  const [paramField, setParamField] = useState<0 | 1 | 2 | 3>(0);
  const [tempInput, setTempInput] = useState(
    params.temperature !== undefined ? String(params.temperature) : '',
  );
  const [maxTokensInput, setMaxTokensInput] = useState(
    params.max_tokens !== undefined ? String(params.max_tokens) : '',
  );
  const [topPInput, setTopPInput] = useState(
    params.top_p !== undefined ? String(params.top_p) : '',
  );
  const [fcInput, setFcInput] = useState(
    params.function_calling ? String(params.function_calling) : '',
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return models;
    return models.filter(
      (m) =>
        m.id.toLowerCase().includes(q) ||
        (m.name ?? '').toLowerCase().includes(q) ||
        (m.owned_by ?? '').toLowerCase().includes(q),
    );
  }, [models, query]);

  const modalInner = Math.max(20, width - 4);
  const compactTabs = modalInner < 50;
  const modelsTabLabel = query.trim()
    ? `[1] Models (${filtered.length}/${models.length})`
    : `[1] Models (${models.length})`;
  const systemTabLabel = compactTabs ? '[2] System' : '[2] System Prompt';
  const paramsTabLabel = compactTabs ? '[3] Params' : '[3] Parameters';

  const safeIdx = Math.min(idx, Math.max(0, filtered.length - 1));
  const maxRows = Math.max(3, height - 12);
  const start = Math.max(
    0,
    Math.min(safeIdx - Math.floor(maxRows / 2), filtered.length - maxRows),
  );
  const visible = filtered.slice(start, start + maxRows);

  const commitModelSelection = () => {
    const chosen = filtered[safeIdx];
    if (chosen) {
      onSelectModel(chosen.id);
      onClose();
    }
  };

  const saveAllParams = () => {
    const nextParams: ChatParams = { ...params };
    const t = Number.parseFloat(tempInput);
    if (!Number.isNaN(t)) nextParams.temperature = t;
    else delete nextParams.temperature;

    const mt = Number.parseInt(maxTokensInput, 10);
    if (!Number.isNaN(mt)) nextParams.max_tokens = mt;
    else delete nextParams.max_tokens;

    const tp = Number.parseFloat(topPInput);
    if (!Number.isNaN(tp)) nextParams.top_p = tp;
    else delete nextParams.top_p;

    const fc = fcInput.trim().toLowerCase();
    if (fc === 'native' || fc === 'legacy') {
      nextParams.function_calling = fc;
    } else {
      delete nextParams.function_calling;
    }

    onSaveSettings(draftSystem, nextParams);
    onClose();
  };

  useInput((input, key) => {
    if (key.escape) {
      onClose();
      return;
    }
    if (key.tab) {
      setTab((prev) =>
        key.shift
          ? prev === 'models'
            ? 'params'
            : prev === 'params'
              ? 'system'
              : 'models'
          : prev === 'models'
            ? 'system'
            : prev === 'system'
              ? 'params'
              : 'models',
      );
      return;
    }
    if (tab === 'models') {
      if (key.ctrl && input === 'r' && onRefreshModels && !refreshing) {
        setRefreshing(true);
        void onRefreshModels().finally(() => setRefreshing(false));
        return;
      }
      if (key.upArrow) {
        setIdx((i) => Math.max(0, i - 1));
      } else if (key.downArrow) {
        setIdx((i) => Math.min(Math.max(0, filtered.length - 1), i + 1));
      } else if (key.pageUp) {
        setIdx((i) => Math.max(0, i - 8));
      } else if (key.pageDown) {
        setIdx((i) => Math.min(Math.max(0, filtered.length - 1), i + 8));
      }
    } else if (tab === 'params') {
      if (key.upArrow) {
        setParamField((f) => (f === 0 ? 3 : ((f - 1) as 0 | 1 | 2 | 3)));
      } else if (key.downArrow) {
        setParamField((f) => (f === 3 ? 0 : ((f + 1) as 0 | 1 | 2 | 3)));
      }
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
    if (tab === 'models') {
      if (evt.action === 'wheel_up') {
        setIdx((i) => Math.max(0, i - 1));
        return;
      }
      if (evt.action === 'wheel_down') {
        setIdx((i) => Math.min(Math.max(0, filtered.length - 1), i + 1));
        return;
      }
    }
    if (evt.action === 'press' && evt.button === 0) {
      const contentY = evt.y - originY - 4;
      const localX = evt.x - originX - 2;
      if (contentY === 0) {
        const modelsTabLen = modelsTabLabel.length;
        if (localX <= modelsTabLen) setTab('models');
        else if (localX <= modelsTabLen + 2 + systemTabLabel.length) setTab('system');
        else setTab('params');
        return;
      }
      if (tab === 'models') {
        const itemIdx = contentY - 4;
        if (itemIdx >= 0 && itemIdx < visible.length) {
          const chosen = visible[itemIdx];
          if (chosen) {
            onSelectModel(chosen.id);
            onClose();
          }
        }
      } else if (tab === 'params') {
        if (contentY === 4) setParamField(0);
        else if (contentY === 6) setParamField(1);
        else if (contentY === 8) setParamField(2);
        else if (contentY === 10) setParamField(3);
      }
    }
  });

  const inputMax = Math.max(10, modalInner - 14);

  return (
    <ModalFrame
      title="Models & Parameters"
      subtitle={refreshing ? 'Refreshing...' : 'Tab: tab  Ctrl+R: refresh'}
      footer="Enter/Click: select  ↑/↓: move  Tab/S-Tab: tab  Esc: close"
      width={width}
      height={height}
    >
      <Box gap={2} marginBottom={1} width={modalInner} height={1} flexShrink={0}>
        <Text bold={tab === 'models'} color={tab === 'models' ? 'cyan' : 'gray'} wrap="truncate-end">
          {modelsTabLabel}
        </Text>
        <Text bold={tab === 'system'} color={tab === 'system' ? 'cyan' : 'gray'} wrap="truncate-end">
          {systemTabLabel}
        </Text>
        <Text bold={tab === 'params'} color={tab === 'params' ? 'cyan' : 'gray'} wrap="truncate-end">
          {paramsTabLabel}
        </Text>
      </Box>

      {tab === 'models' && (
        <Box flexDirection="column" width={modalInner}>
          <Box marginBottom={1} width={modalInner} height={1} flexShrink={0}>
            <Text color="yellow">Filter: </Text>
            <Box width={Math.max(10, modalInner - 8)} height={1}>
              <TextInput
                value={query}
                onChange={(val) => {
                  setQuery(val);
                  setIdx(0);
                }}
                onSubmit={commitModelSelection}
                placeholder="Type to filter models..."
                focus
                maxWidth={Math.max(10, modalInner - 8)}
              />
            </Box>
          </Box>
          {visible.length === 0 ? (
            <Box width={modalInner} height={1} flexShrink={0}>
              <Text dimColor wrap="truncate-end">
                {models.length === 0
                  ? 'No models loaded from server. Press Ctrl+R to refresh.'
                  : 'No matching models'}
              </Text>
            </Box>
          ) : (
            visible.map((m, i) => {
              const actual = start + i;
              const isSelected = actual === safeIdx;
              const isCurrent = m.id === selectedModelId;
              const displayName =
                m.name && m.name !== m.id ? `${m.name} (${m.id})` : m.id;
              return (
                <Box key={m.id} width={modalInner} height={1} flexShrink={0}>
                  <Text
                    inverse={isSelected}
                    color={isCurrent ? 'green' : undefined}
                    wrap="truncate-end"
                  >
                    {isCurrent ? '* ' : '  '}
                    {displayName}
                    {m.owned_by ? ` [${m.owned_by}]` : ''}
                  </Text>
                </Box>
              );
            })
          )}
        </Box>
      )}

      {tab === 'system' && (
        <Box flexDirection="column" gap={1} width={modalInner}>
          <Text wrap="truncate-end">System prompt for this chat (empty to clear):</Text>
          <Box borderStyle="single" borderColor="cyan" paddingX={1} width={modalInner} height={3}>
            <TextInput
              value={draftSystem}
              onChange={setDraftSystem}
              onSubmit={saveAllParams}
              placeholder="You are a helpful assistant..."
              focus
              maxWidth={Math.max(10, modalInner - 4)}
            />
          </Box>
        </Box>
      )}

      {tab === 'params' && (
        <Box flexDirection="column" gap={1} width={modalInner}>
          <Text dimColor wrap="truncate-end">Use ↑/↓ to choose a field, Enter to save.</Text>
          <Box width={modalInner} height={1}>
            <Text color={paramField === 0 ? 'cyan' : 'white'}>Temperature: </Text>
            <Box width={inputMax} height={1}>
              <TextInput
                value={tempInput}
                onChange={setTempInput}
                onSubmit={saveAllParams}
                placeholder="default (e.g. 0.7)"
                focus={paramField === 0}
                maxWidth={inputMax}
              />
            </Box>
          </Box>
          <Box width={modalInner} height={1}>
            <Text color={paramField === 1 ? 'cyan' : 'white'}>Max tokens:  </Text>
            <Box width={inputMax} height={1}>
              <TextInput
                value={maxTokensInput}
                onChange={setMaxTokensInput}
                onSubmit={saveAllParams}
                placeholder="default (e.g. 2048)"
                focus={paramField === 1}
                maxWidth={inputMax}
              />
            </Box>
          </Box>
          <Box width={modalInner} height={1}>
            <Text color={paramField === 2 ? 'cyan' : 'white'}>Top P:       </Text>
            <Box width={inputMax} height={1}>
              <TextInput
                value={topPInput}
                onChange={setTopPInput}
                onSubmit={saveAllParams}
                placeholder="default (e.g. 0.9)"
                focus={paramField === 2}
                maxWidth={inputMax}
              />
            </Box>
          </Box>
          <Box width={modalInner} height={1}>
            <Text color={paramField === 3 ? 'cyan' : 'white'}>Fn Calling:  </Text>
            <Box width={inputMax} height={1}>
              <TextInput
                value={fcInput}
                onChange={setFcInput}
                onSubmit={saveAllParams}
                placeholder="native / legacy"
                focus={paramField === 3}
                maxWidth={inputMax}
              />
            </Box>
          </Box>
        </Box>
      )}
    </ModalFrame>
  );
}
