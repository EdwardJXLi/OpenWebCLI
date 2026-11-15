import React, { useMemo, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import {
  getMessageReasoning,
  getMessageText,
  getMessageToolCalls,
  getSiblingsInfo,
} from '../../api/chatTree.js';
import type { ChatMessageNode, ChatObject } from '../../api/types.js';
import { renderMarkdown } from '../utils/markdown.js';
import { TextInput } from './TextInput.js';

export interface ChatViewProps {
  chat: ChatObject;
  messages: ChatMessageNode[];
  isStreaming: boolean;
  focused: boolean;
  width: number;
  height: number;
  onEditUserMessage: (messageId: string, newContent: string) => void;
  onRegenerateMessage: (assistantMessageId: string) => void;
  onSwitchBranch: (messageId: string, direction: 'prev' | 'next') => void;
  onCopyMessage: (content: string) => void;
}

interface RenderedLine {
  key: string;
  node: React.ReactNode;
}

export function ChatView({
  chat,
  messages,
  isStreaming,
  focused,
  width,
  height,
  onEditUserMessage,
  onRegenerateMessage,
  onSwitchBranch,
  onCopyMessage,
}: ChatViewProps): React.JSX.Element {
  const [selectedMsgIdx, setSelectedMsgIdx] = useState<number>(Math.max(0, messages.length - 1));
  const [scrollOffset, setScrollOffset] = useState<number>(0);
  const [showReasoning, setShowReasoning] = useState<boolean>(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<string>('');

  const safeMsgIdx = Math.min(selectedMsgIdx, Math.max(0, messages.length - 1));
  const selectedMsg = messages[safeMsgIdx];
  const innerWidth = Math.max(24, width - 4);
  const contentWidth = Math.max(20, innerWidth - 4);

  useInput(
    (input, key) => {
      if (editingId) {
        if (key.escape) {
          setEditingId(null);
        }
        return;
      }

      if (key.upArrow || input === 'k') {
        setScrollOffset((s) => s + 3);
        return;
      }
      if (key.downArrow || input === 'j') {
        setScrollOffset((s) => Math.max(0, s - 3));
        return;
      }
      if (key.pageUp) {
        setScrollOffset((s) => s + Math.max(5, height - 6));
        return;
      }
      if (key.pageDown) {
        setScrollOffset((s) => Math.max(0, s - Math.max(5, height - 6)));
        return;
      }
      if (input === 'G') {
        setScrollOffset(0);
        setSelectedMsgIdx(Math.max(0, messages.length - 1));
        return;
      }
      if (input === 'p') {
        setSelectedMsgIdx((i) => Math.max(0, i - 1));
        return;
      }
      if (input === 'n') {
        setSelectedMsgIdx((i) => Math.min(Math.max(0, messages.length - 1), i + 1));
        return;
      }
      if (input === 't') {
        setShowReasoning((v) => !v);
        return;
      }
      if (!selectedMsg || isStreaming) {
        return;
      }
      if (input === '[' || key.leftArrow) {
        onSwitchBranch(selectedMsg.id, 'prev');
        return;
      }
      if (input === ']' || key.rightArrow) {
        onSwitchBranch(selectedMsg.id, 'next');
        return;
      }
      if (input === 'y') {
        onCopyMessage(getMessageText(selectedMsg));
        return;
      }
      if (input === 'g' && selectedMsg.role === 'assistant') {
        onRegenerateMessage(selectedMsg.id);
        return;
      }
      if (input === 'e' && selectedMsg.role === 'user') {
        setEditingId(selectedMsg.id);
        setEditDraft(selectedMsg.content);
      }
    },
    { isActive: focused },
  );

  const renderedLines = useMemo<RenderedLine[]>(() => {
    if (messages.length === 0) {
      return [
        { key: 'empty-0', node: <Text> </Text> },
        {
          key: 'empty-1',
          node: (
            <Text>
              {'  '}
              <Text bold color="cyan">
                ◆ OpenWebCLI
              </Text>
            </Text>
          ),
        },
        { key: 'empty-2', node: <Text> </Text> },
        {
          key: 'empty-3',
          node: (
            <Text>
              {'  '}
              <Text color="green" bold>
                Ctrl+M
              </Text>
              <Text> switch model   </Text>
              <Text color="cyan" bold>
                Ctrl+K
              </Text>
              <Text> command palette   </Text>
              <Text color="yellow" bold>
                Ctrl+B
              </Text>
              <Text> toggle sidebar</Text>
            </Text>
          ),
        },
        {
          key: 'empty-4',
          node: (
            <Text>
              {'  '}
              <Text color="magenta" bold>
                /knowledge
              </Text>
              <Text> attach RAG   </Text>
              <Text color="blue" bold>
                /tools
              </Text>
              <Text> web &amp; tools   </Text>
              <Text color="gray" bold>
                Tab
              </Text>
              <Text> switch pane focus</Text>
            </Text>
          ),
        },
      ];
    }

    const lines: RenderedLine[] = [];

    messages.forEach((msg, idx) => {
      const isSelected = focused && idx === safeMsgIdx;
      const branch = getSiblingsInfo(chat, msg.id);
      const branchLabel = branch.total > 1 ? ` [${branch.index + 1}/${branch.total}]` : '';
      const isUser = msg.role === 'user';
      const isAssistant = msg.role === 'assistant';
      const roleTag = isUser
        ? 'You'
        : isAssistant
          ? msg.modelName ?? msg.model ?? 'Assistant'
          : 'System';
      const roleColor = isUser ? 'cyan' : isAssistant ? 'green' : 'yellow';
      const roleGlyph = isUser ? '●' : isAssistant ? '◆' : '◈';
      const timeLabel = msg.timestamp
        ? new Date(msg.timestamp * 1000).toLocaleTimeString([], {
            hour: '2-digit',
            minute: '2-digit',
          })
        : '';

      const headerPrefixLen = 2 + (roleTag.length + 2) + branchLabel.length + 2;
      const timeWidth = timeLabel ? timeLabel.length + 1 : 0;
      const ruleWidth = Math.max(4, innerWidth - headerPrefixLen - timeWidth);

      lines.push({
        key: `${msg.id}:hdr`,
        node: (
          <Text>
            <Text color={isSelected ? 'yellow' : roleColor} bold>
              {isSelected ? '▶ ' : `${roleGlyph} `}
            </Text>
            <Text color={roleColor} bold inverse={isSelected}>
              {` ${roleTag} `}
            </Text>
            {branchLabel && (
              <Text color="magenta" bold>
                {branchLabel}
              </Text>
            )}
            <Text dimColor>{` ${'─'.repeat(ruleWidth)} `}</Text>
            {timeLabel && <Text dimColor>{timeLabel}</Text>}
          </Text>
        ),
      });

      if (msg.files && msg.files.length > 0) {
        const names = msg.files.map((f) => f.name ?? f.id).join(', ');
        lines.push({
          key: `${msg.id}:files`,
          node: (
            <Text color="magenta">
              {'  '}📎 Attached: {names}
            </Text>
          ),
        });
      }

      if (msg.statusHistory && msg.statusHistory.length > 0) {
        const lastStatus = msg.statusHistory[msg.statusHistory.length - 1];
        if (lastStatus?.description) {
          lines.push({
            key: `${msg.id}:status`,
            node: (
              <Text color="blue" italic>
                {'  '}↻ {lastStatus.description}
              </Text>
            ),
          });
        }
      }

      const toolCalls = getMessageToolCalls(msg);
      if (toolCalls.length > 0) {
        toolCalls.forEach((tc, tcIdx) => {
          lines.push({
            key: `${msg.id}:tool-${tcIdx}`,
            node: (
              <Text color="magenta">
                {'  '}⚙ Tool: <Text bold>{tc.name}</Text>
                {tc.status ? <Text dimColor>{` (${tc.status})`}</Text> : null}
              </Text>
            ),
          });
        });
      }

      const reasoningText = getMessageReasoning(msg);
      if (reasoningText) {
        if (showReasoning) {
          lines.push({
            key: `${msg.id}:think-open`,
            node: <Text color="yellow" dimColor>{'  ┌─ thinking'}</Text>,
          });
          reasoningText.split('\n').forEach((rLine, rIdx) => {
            lines.push({
              key: `${msg.id}:think-${rIdx}`,
              node: (
                <Text dimColor italic>
                  <Text color="yellow">{'  │ '}</Text>
                  {rLine}
                </Text>
              ),
            });
          });
          lines.push({
            key: `${msg.id}:think-close`,
            node: <Text color="yellow" dimColor>{'  └────────────'}</Text>,
          });
        } else {
          lines.push({
            key: `${msg.id}:think-hidden`,
            node: (
              <Text color="yellow" dimColor italic>
                {'  '}◇ Thinking ({reasoningText.length} chars — press t in ChatView to expand)
              </Text>
            ),
          });
        }
      }

      const errorText =
        typeof msg.error === 'object' && msg.error
          ? msg.error.content
          : msg.error
            ? 'Generation failed'
            : '';
      const displayText = getMessageText(msg);

      if (errorText) {
        lines.push({
          key: `${msg.id}:err`,
          node: (
            <Text color="red" bold>
              {'  '}✖ Error: {errorText}
            </Text>
          ),
        });
      } else if (displayText) {
        const formatted = renderMarkdown(displayText, contentWidth);
        formatted.split('\n').forEach((l, lineIdx) => {
          lines.push({
            key: `${msg.id}:body-${lineIdx}`,
            node: (
              <Text>
                <Text color={roleColor} dimColor>
                  {'  │ '}
                </Text>
                {l}
              </Text>
            ),
          });
        });
      } else if (isStreaming && idx === messages.length - 1) {
        lines.push({
          key: `${msg.id}:cursor`,
          node: (
            <Text color="yellow" bold>
              {'  │ ▌'}
            </Text>
          ),
        });
      }

      if (msg.sources && msg.sources.length > 0) {
        const sourceNames = msg.sources
          .map((s) => s.source?.name ?? s.source?.url ?? s.source?.id ?? 'source')
          .slice(0, 5);
        lines.push({
          key: `${msg.id}:sources`,
          node: (
            <Text color="blue">
              {'  '}Sources: {sourceNames.join(' · ')}
            </Text>
          ),
        });
      }

      if (msg.usage?.total_tokens) {
        lines.push({
          key: `${msg.id}:usage`,
          node: (
            <Text dimColor>
              {'  '}tokens: {msg.usage.total_tokens}
            </Text>
          ),
        });
      }

      lines.push({ key: `${msg.id}:gap`, node: <Text> </Text> });
    });

    return lines;
  }, [
    messages,
    focused,
    safeMsgIdx,
    chat,
    showReasoning,
    innerWidth,
    contentWidth,
    isStreaming,
  ]);

  const viewportHeight = Math.max(4, height - (editingId ? 5 : 3));
  const maxOffset = Math.max(0, renderedLines.length - viewportHeight);
  const clampedOffset = Math.min(scrollOffset, maxOffset);
  const startLine = Math.max(0, renderedLines.length - viewportHeight - clampedOffset);
  const visibleLines = renderedLines.slice(startLine, startLine + viewportHeight);

  return (
    <Box
      flexDirection="column"
      width={width}
      height={height}
      borderStyle="single"
      borderColor={focused ? 'cyan' : 'gray'}
      paddingX={1}
    >
      <Box flexDirection="column" flexGrow={1}>
        {visibleLines.map((line) => (
          <Box key={line.key} width={innerWidth}>
            {line.node}
          </Box>
        ))}
      </Box>

      {editingId ? (
        <Box borderStyle="single" borderColor="yellow" paddingX={1}>
          <Text color="yellow" bold>
            Edit:{' '}
          </Text>
          <TextInput
            value={editDraft}
            onChange={setEditDraft}
            onSubmit={(val) => {
              if (val.trim()) {
                onEditUserMessage(editingId, val.trim());
              }
              setEditingId(null);
            }}
            focus={focused}
          />
        </Box>
      ) : (
        <Box justifyContent="space-between">
          <Text dimColor={!focused} color={focused ? 'cyan' : undefined}>
            {focused
              ? 'j/k:scroll  p/n:msg  [/]:branch  g:regen  e:edit  y:copy  t:thinking  G:bottom'
              : 'Tab: focus messages'}
          </Text>
          {clampedOffset > 0 && (
            <Text color="yellow" bold>
              ↑ {clampedOffset} lines
            </Text>
          )}
        </Box>
      )}
    </Box>
  );
}
