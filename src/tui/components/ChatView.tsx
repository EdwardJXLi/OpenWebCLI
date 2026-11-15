import React, { useMemo, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import { getSiblingsInfo } from '../../api/chatTree.js';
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
  const contentWidth = Math.max(24, width - 6);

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
        onCopyMessage(selectedMsg.content);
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

  const renderedLines = useMemo(() => {
    if (messages.length === 0) {
      return [
        '',
        '  Start a conversation by typing below.',
        '  Tips: /help for commands, Ctrl+M for models, Ctrl+B for sidebar, Tab to switch focus.',
      ];
    }

    const lines: string[] = [];
    messages.forEach((msg, idx) => {
      const isSelected = focused && idx === safeMsgIdx;
      const branch = getSiblingsInfo(chat, msg.id);
      const branchLabel = branch.total > 1 ? ` [${branch.index + 1}/${branch.total}]` : '';
      const roleTag =
        msg.role === 'user'
          ? 'YOU'
          : msg.role === 'assistant'
            ? msg.modelName ?? msg.model ?? 'ASSISTANT'
            : 'SYSTEM';
      const marker = isSelected ? '▶ ' : '';
      const header = `${marker}${roleTag}${branchLabel}`;

      lines.push(header);

      if (msg.files && msg.files.length > 0) {
        const names = msg.files.map((f) => f.name ?? f.id).join(', ');
        lines.push(`  [attached: ${names}]`);
      }

      if (msg.statusHistory && msg.statusHistory.length > 0) {
        const lastStatus = msg.statusHistory[msg.statusHistory.length - 1];
        if (lastStatus?.description) {
          lines.push(`  [status: ${lastStatus.description}]`);
        }
      }

      if (msg.reasoning_content) {
        if (showReasoning) {
          lines.push('  <thinking>');
          for (const rLine of msg.reasoning_content.split('\n')) {
            lines.push(`  ${rLine}`);
          }
          lines.push('  </thinking>');
        } else {
          lines.push(`  [thinking hidden (${msg.reasoning_content.length} chars) - press t in ChatView]`);
        }
      }

      if (typeof msg.error === 'object' && msg.error?.content) {
        lines.push(`  Error: ${msg.error.content}`);
      } else if (msg.content) {
        const formatted = renderMarkdown(msg.content, contentWidth);
        for (const l of formatted.split('\n')) {
          lines.push(`  ${l}`);
        }
      } else if (isStreaming && idx === messages.length - 1) {
        lines.push('  ▌');
      }

      if (msg.sources && msg.sources.length > 0) {
        const sourceNames = msg.sources
          .map((s) => s.source?.name ?? s.source?.url ?? s.source?.id ?? 'source')
          .slice(0, 5);
        lines.push(`  Sources: ${sourceNames.join(' | ')}`);
      }

      if (msg.usage?.total_tokens) {
        lines.push(`  [tokens: ${msg.usage.total_tokens}]`);
      }

      lines.push('');
    });

    return lines;
  }, [
    messages,
    focused,
    safeMsgIdx,
    chat,
    showReasoning,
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
        {visibleLines.map((line, i) => (
          <Text key={`${startLine + i}`} wrap="truncate-end">
            {line}
          </Text>
        ))}
      </Box>

      {editingId ? (
        <Box borderStyle="round" borderColor="yellow" paddingX={1}>
          <Text color="yellow">Edit msg: </Text>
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
          <Text dimColor>
            {focused
              ? 'j/k:scroll p/n:select msg [/]:branch g:regen e:edit y:copy t:thinking G:bottom'
              : 'Tab: focus messages'}
          </Text>
          {clampedOffset > 0 && <Text color="yellow">+{clampedOffset} lines</Text>}
        </Box>
      )}
    </Box>
  );
}
