import React, { useEffect, useMemo, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import {
  getMessageReasoning,
  getMessageText,
  getMessageToolCalls,
  getSiblingsInfo,
} from '../../api/chatTree.js';
import type { ChatMessageNode, ChatObject } from '../../api/types.js';
import { renderMarkdown } from '../utils/markdown.js';
import { isSgrMouseInput } from '../utils/mouse.js';
import { TextInput } from './TextInput.js';

export interface RenderedLine {
  key: string;
  msgIdx?: number;
  node: React.ReactNode;
}

export interface ChatViewProps {
  chatKey: string;
  chat: ChatObject;
  messages: ChatMessageNode[];
  isStreaming: boolean;
  focused: boolean;
  allowArrowScroll?: boolean;
  externalScroll?: { seq: number; delta: number };
  externalClick?: { seq: number; localY: number; localX: number };
  width: number;
  height: number;
  onEditUserMessage: (messageId: string, newContent: string) => void;
  onRegenerateMessage: (assistantMessageId: string) => void;
  onSwitchBranch: (messageId: string, direction: 'prev' | 'next') => void;
  onCopyMessage: (content: string) => void;
}

export function ChatView({
  chatKey,
  chat,
  messages,
  isStreaming,
  focused,
  allowArrowScroll = false,
  externalScroll,
  externalClick,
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

  useEffect(() => {
    setScrollOffset(0);
    setSelectedMsgIdx(Math.max(0, messages.length - 1));
    setEditingId(null);
  }, [chatKey]);

  const renderedLines = useMemo<RenderedLine[]>(() => {
    if (messages.length === 0) {
      return [
        { key: 'empty-0', node: <Text> </Text> },
        {
          key: 'empty-1',
          node: (
            <Text wrap="truncate-end">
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
            <Text wrap="truncate-end">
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
            <Text wrap="truncate-end">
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
        msgIdx: idx,
        node: (
          <Text wrap="truncate-end">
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
          msgIdx: idx,
          node: (
            <Text color="magenta" wrap="truncate-end">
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
            msgIdx: idx,
            node: (
              <Text color="blue" italic wrap="truncate-end">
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
            msgIdx: idx,
            node: (
              <Text color="magenta" wrap="truncate-end">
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
            msgIdx: idx,
            node: (
              <Text color="yellow" dimColor wrap="truncate-end">
                {'  ┌─ thinking'}
              </Text>
            ),
          });
          reasoningText.split('\n').forEach((rLine, rIdx) => {
            lines.push({
              key: `${msg.id}:think-${rIdx}`,
              msgIdx: idx,
              node: (
                <Text dimColor italic wrap="truncate-end">
                  <Text color="yellow">{'  │ '}</Text>
                  {rLine}
                </Text>
              ),
            });
          });
          lines.push({
            key: `${msg.id}:think-close`,
            msgIdx: idx,
            node: (
              <Text color="yellow" dimColor wrap="truncate-end">
                {'  └────────────'}
              </Text>
            ),
          });
        } else {
          lines.push({
            key: `${msg.id}:think-hidden`,
            msgIdx: idx,
            node: (
              <Text color="yellow" dimColor italic wrap="truncate-end">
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
          msgIdx: idx,
          node: (
            <Text color="red" bold wrap="truncate-end">
              {'  '}✖ Error: {errorText}
            </Text>
          ),
        });
      } else if (displayText) {
        const formatted = renderMarkdown(displayText, contentWidth);
        formatted.split('\n').forEach((l, lineIdx) => {
          lines.push({
            key: `${msg.id}:body-${lineIdx}`,
            msgIdx: idx,
            node: (
              <Text wrap="truncate-end">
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
          msgIdx: idx,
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
          msgIdx: idx,
          node: (
            <Text color="blue" wrap="truncate-end">
              {'  '}Sources: {sourceNames.join(' · ')}
            </Text>
          ),
        });
      }

      if (msg.usage?.total_tokens) {
        lines.push({
          key: `${msg.id}:usage`,
          msgIdx: idx,
          node: (
            <Text dimColor wrap="truncate-end">
              {'  '}tokens: {msg.usage.total_tokens}
            </Text>
          ),
        });
      }

      lines.push({ key: `${msg.id}:gap`, msgIdx: idx, node: <Text> </Text> });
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

  const scrollBy = (delta: number) => {
    setScrollOffset((s) => Math.max(0, Math.min(maxOffset, Math.min(s, maxOffset) + delta)));
  };

  useEffect(() => {
    if (!externalScroll || externalScroll.seq === 0) return;
    scrollBy(externalScroll.delta);
  }, [externalScroll]);

  useEffect(() => {
    if (!externalClick || externalClick.seq === 0) return;
    // localY is 0-based inside ChatView: 0 = top border, 1..viewportHeight = lines, height-2 = footer
    if (externalClick.localY === height - 2 && clampedOffset > 0 && externalClick.localX >= width - 10) {
      setScrollOffset(0);
      return;
    }
    const lineIdx = externalClick.localY - 1;
    if (lineIdx >= 0 && lineIdx < visibleLines.length) {
      const clickedLine = visibleLines[lineIdx];
      if (clickedLine?.msgIdx !== undefined) {
        setSelectedMsgIdx(clickedLine.msgIdx);
      }
    }
  }, [externalClick]);

  useInput(
    (input, key) => {
      if (isSgrMouseInput(input)) {
        return;
      }

      if (editingId) {
        if (key.escape) {
          setEditingId(null);
        }
        return;
      }

      if (key.upArrow) {
        scrollBy(2);
        return;
      }
      if (key.downArrow) {
        scrollBy(-2);
        return;
      }
      if (key.pageUp) {
        scrollBy(Math.max(4, viewportHeight - 2));
        return;
      }
      if (key.pageDown) {
        scrollBy(-Math.max(4, viewportHeight - 2));
        return;
      }
      if (key.home) {
        setScrollOffset(maxOffset);
        return;
      }
      if (key.end) {
        setScrollOffset(0);
        return;
      }

      if (!focused) {
        return;
      }

      if (input === 'k') {
        scrollBy(2);
        return;
      }
      if (input === 'j') {
        scrollBy(-2);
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
        setEditDraft(getMessageText(selectedMsg));
      }
    },
    { isActive: focused || allowArrowScroll },
  );

  const footerText = focused
    ? '↑/↓/j/k:scroll  p/n:msg  [/]:branch  g:regen  e:edit  y:copy  t:think  G:end'
    : '↑/↓:scroll  Tab:focus chat';

  return (
    <Box
      flexDirection="column"
      width={width}
      height={height}
      borderStyle="single"
      borderColor={focused ? 'cyan' : 'gray'}
      paddingX={1}
    >
      <Box flexDirection="column" flexGrow={1} height={viewportHeight}>
        {visibleLines.map((line) => (
          <Box key={line.key} width={innerWidth} height={1}>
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
        <Box justifyContent="space-between" width={innerWidth} height={1}>
          <Text dimColor={!focused} color={focused ? 'cyan' : undefined} wrap="truncate-end">
            {footerText}
          </Text>
          {clampedOffset > 0 && (
            <Text color="yellow" bold>
              {` ↑${clampedOffset}`}
            </Text>
          )}
        </Box>
      )}
    </Box>
  );
}
