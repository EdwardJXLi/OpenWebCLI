import React, { useEffect, useMemo, useRef, useState } from 'react';
import chalk from 'chalk';
import { Box, Text, useInput } from 'ink';
import {
  getMessageReasoning,
  getMessageText,
  getMessageToolCalls,
  getSiblingsInfo,
} from '../../api/chatTree.js';
import type { ChatMessageNode, ChatObject } from '../../api/types.js';
import {
  extractLineLinkSpans,
  highlightAnsiSpan,
  isClickableUrl,
  renderMarkdownLines,
  wrapOsc8,
  type MarkdownLinkSpan,
} from '../utils/markdown.js';
import { isSgrMouseInput } from '../utils/mouse.js';
import { useMouse } from '../utils/useMouse.js';
import { TextInput } from './TextInput.js';

export interface RenderedLine {
  key: string;
  msgIdx?: number;
  links?: MarkdownLinkSpan[];
  node: React.ReactNode;
  renderHovered?: (hovered: MarkdownLinkSpan) => React.ReactNode;
}

export interface HoveredLink {
  lineKey: string;
  startCol: number;
  endCol: number;
  url: string;
}

export function findClickedLink(
  line: Pick<RenderedLine, 'links'> | undefined,
  localX: number,
): MarkdownLinkSpan | undefined {
  if (!line?.links || line.links.length === 0) {
    return undefined;
  }
  const textCol = localX - 2;
  return line.links.find((link) => textCol >= link.startCol && textCol < link.endCol);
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
  originX?: number;
  originY?: number;
  mouseActive?: boolean;
  width: number;
  height: number;
  onEditUserMessage: (messageId: string, newContent: string) => void;
  onRegenerateMessage: (assistantMessageId: string) => void;
  onSwitchBranch: (messageId: string, direction: 'prev' | 'next') => void;
  onCopyMessage: (content: string) => void;
  onOpenUrl?: (url: string) => void;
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
  originX,
  originY,
  mouseActive = true,
  width,
  height,
  onEditUserMessage,
  onRegenerateMessage,
  onSwitchBranch,
  onCopyMessage,
  onOpenUrl,
}: ChatViewProps): React.JSX.Element {
  const [selectedMsgIdx, setSelectedMsgIdx] = useState<number>(Math.max(0, messages.length - 1));
  const [scrollOffset, setScrollOffset] = useState<number>(0);
  const [showReasoning, setShowReasoning] = useState<boolean>(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<string>('');
  const [hoveredLink, setHoveredLink] = useState<HoveredLink | null>(null);
  const lastLoadedKeyRef = useRef<string>('');
  const onOpenUrlRef = useRef(onOpenUrl);
  onOpenUrlRef.current = onOpenUrl;
  const hoveredLinkRef = useRef<HoveredLink | null>(null);
  hoveredLinkRef.current = hoveredLink;

  const safeMsgIdx = Math.min(selectedMsgIdx, Math.max(0, messages.length - 1));
  const selectedMsg = messages[safeMsgIdx];
  const innerWidth = Math.max(24, width - 4);
  const contentWidth = Math.max(20, innerWidth - 4);

  useEffect(() => {
    if (!focused) {
      setEditingId(null);
    }
  }, [focused]);

  useEffect(() => {
    setScrollOffset(0);
    setSelectedMsgIdx(Math.max(0, messages.length - 1));
    setEditingId(null);
    lastLoadedKeyRef.current = messages.length > 0 ? chatKey : '';
  }, [chatKey]);

  useEffect(() => {
    if (messages.length > 0 && lastLoadedKeyRef.current !== chatKey) {
      lastLoadedKeyRef.current = chatKey;
      setSelectedMsgIdx(messages.length - 1);
      setScrollOffset(0);
    }
  }, [chatKey, messages.length]);

  const { renderedLines, messageRanges } = useMemo(() => {
    if (messages.length === 0) {
      const emptyLines: RenderedLine[] = [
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
              <Text> models  </Text>
              <Text color="cyan" bold>
                Ctrl+K
              </Text>
              <Text> commands  </Text>
              <Text color="yellow" bold>
                Ctrl+B
              </Text>
              <Text> sidebar</Text>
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
              <Text> RAG  </Text>
              <Text color="blue" bold>
                /tools
              </Text>
              <Text> tools  </Text>
              <Text color="gray" bold>
                Tab / Shift+Tab
              </Text>
              <Text> focus</Text>
            </Text>
          ),
        },
      ];
      return {
        renderedLines: emptyLines,
        messageRanges: [] as Array<{ start: number; end: number }>,
      };
    }

    const lines: RenderedLine[] = [];
    const ranges: Array<{ start: number; end: number }> = [];

    messages.forEach((msg, idx) => {
      const start = lines.length;
      const isSelected = focused && idx === safeMsgIdx;
      const branch = getSiblingsInfo(chat, msg.id);
      const branchLabel =
        branch.total > 1 ? ` [←/→ ${branch.index + 1}/${branch.total}]` : '';
      const isUser = msg.role === 'user';
      const isAssistant = msg.role === 'assistant';
      const rawRoleTag = isUser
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

      const timeWidth = timeLabel ? timeLabel.length + 1 : 0;
      const reservedForChrome = 2 + 2 + branchLabel.length + 4 + timeWidth;
      const maxRoleWidth = Math.max(6, innerWidth - reservedForChrome);
      const roleTag =
        rawRoleTag.length > maxRoleWidth
          ? `${rawRoleTag.slice(0, maxRoleWidth - 1)}…`
          : rawRoleTag;
      const headerPrefixLen = 2 + (roleTag.length + 2) + branchLabel.length + 2;
      const ruleWidth = Math.max(2, innerWidth - headerPrefixLen - timeWidth);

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
                {'  '}◇ Thinking ({reasoningText.length} chars — press t to expand)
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
        const formattedLines = renderMarkdownLines(displayText, contentWidth);
        formattedLines.forEach((mdLine, lineIdx) => {
          const shiftedLinks =
            mdLine.links.length > 0
              ? mdLine.links.map((s) => ({
                  startCol: s.startCol + 4,
                  endCol: s.endCol + 4,
                  url: s.url,
                }))
              : undefined;
          lines.push({
            key: `${msg.id}:body-${lineIdx}`,
            msgIdx: idx,
            links: shiftedLinks,
            node: (
              <Text wrap="truncate-end">
                <Text color={roleColor} dimColor>
                  {'  │ '}
                </Text>
                {mdLine.text}
              </Text>
            ),
            renderHovered:
              shiftedLinks !== undefined
                ? (hovered) => (
                    <Text wrap="truncate-end">
                      <Text color={roleColor} dimColor>
                        {'  │ '}
                      </Text>
                      {highlightAnsiSpan(mdLine.text, hovered.startCol - 4, hovered.endCol - 4)}
                    </Text>
                  )
                : undefined,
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
        const sourceParts = msg.sources.slice(0, 5).map((s) => {
          const label = s.source?.name ?? s.source?.url ?? s.source?.id ?? 'source';
          const url = s.source?.url ?? '';
          return isClickableUrl(url) ? wrapOsc8(chalk.underline.blue(label), url) : label;
        });
        const sourceLineText = `  Sources: ${sourceParts.join(' · ')}`;
        const sourceLinks = extractLineLinkSpans(sourceLineText);
        lines.push({
          key: `${msg.id}:sources`,
          msgIdx: idx,
          links: sourceLinks.length > 0 ? sourceLinks : undefined,
          node: (
            <Text color="blue" wrap="truncate-end">
              {sourceLineText}
            </Text>
          ),
          renderHovered:
            sourceLinks.length > 0
              ? (hovered) => (
                  <Text color="blue" wrap="truncate-end">
                    {highlightAnsiSpan(sourceLineText, hovered.startCol, hovered.endCol)}
                  </Text>
                )
              : undefined,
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

      const end = lines.length - 1;
      ranges.push({ start, end });
      lines.push({ key: `${msg.id}:gap`, msgIdx: idx, node: <Text> </Text> });
    });

    return { renderedLines: lines, messageRanges: ranges };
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
  const visibleLinesRef = useRef(visibleLines);
  visibleLinesRef.current = visibleLines;

  useEffect(() => {
    setHoveredLink(null);
  }, [chatKey, clampedOffset, mouseActive]);

  useMouse(
    (evt) => {
      if (evt.action !== 'motion' || originX === undefined || originY === undefined) {
        return;
      }
      const localX = evt.x - originX;
      const localY = evt.y - originY;
      let nextHover: HoveredLink | null = null;
      if (localX >= 0 && localX < width && localY >= 1 && localY <= visibleLinesRef.current.length) {
        const line = visibleLinesRef.current[localY - 1];
        const hitLink = findClickedLink(line, localX);
        if (line && hitLink) {
          nextHover = {
            lineKey: line.key,
            startCol: hitLink.startCol,
            endCol: hitLink.endCol,
            url: hitLink.url,
          };
        }
      }
      const prev = hoveredLinkRef.current;
      if (
        prev?.lineKey === nextHover?.lineKey &&
        prev?.startCol === nextHover?.startCol &&
        prev?.endCol === nextHover?.endCol &&
        prev?.url === nextHover?.url
      ) {
        return;
      }
      setHoveredLink(nextHover);
    },
    { isActive: mouseActive && originX !== undefined && originY !== undefined },
  );

  const scrollBy = (delta: number) => {
    setScrollOffset((s) => Math.max(0, Math.min(maxOffset, Math.min(s, maxOffset) + delta)));
  };

  const scrollToRange = (range: { start: number; end: number }, preferEdge: 'top' | 'bottom') => {
    const viewEnd = startLine + viewportHeight - 1;
    let nextStart = startLine;
    if (preferEdge === 'top') {
      if (range.start < startLine || range.start > viewEnd) {
        nextStart = range.start;
      } else if (range.end > viewEnd && range.end - range.start < viewportHeight) {
        nextStart = range.end - viewportHeight + 1;
      }
    } else {
      if (range.end > viewEnd) {
        nextStart = range.end - viewportHeight + 1;
      } else if (range.start < startLine) {
        nextStart = range.start;
      }
    }
    const maxStart = Math.max(0, renderedLines.length - viewportHeight);
    const clampedStart = Math.max(0, Math.min(maxStart, nextStart));
    setScrollOffset(Math.max(0, maxStart - clampedStart));
  };

  const stepMessage = (delta: -1 | 1) => {
    if (messages.length === 0) return;
    const currentRange = messageRanges[safeMsgIdx];
    const viewEnd = startLine + viewportHeight - 1;

    if (delta === -1) {
      // If current message extends above viewport, scroll up within it first
      if (currentRange && currentRange.start < startLine) {
        scrollBy(Math.min(3, startLine - currentRange.start));
        return;
      }
      if (safeMsgIdx > 0) {
        const nextIdx = safeMsgIdx - 1;
        setSelectedMsgIdx(nextIdx);
        const nextRange = messageRanges[nextIdx];
        if (nextRange) {
          scrollToRange(nextRange, 'top');
        }
      } else if (clampedOffset < maxOffset) {
        setScrollOffset(maxOffset);
      }
    } else {
      // If current message extends below viewport, scroll down within it first
      if (currentRange && currentRange.end > viewEnd) {
        scrollBy(-Math.min(3, currentRange.end - viewEnd));
        return;
      }
      if (safeMsgIdx < messages.length - 1) {
        const nextIdx = safeMsgIdx + 1;
        setSelectedMsgIdx(nextIdx);
        const nextRange = messageRanges[nextIdx];
        if (nextRange) {
          scrollToRange(nextRange, 'bottom');
        }
      } else if (clampedOffset > 0) {
        setScrollOffset(0);
      }
    }
  };

  useEffect(() => {
    if (!externalScroll || externalScroll.seq === 0) return;
    scrollBy(externalScroll.delta);
  }, [externalScroll]);

  useEffect(() => {
    if (!externalClick || externalClick.seq === 0) return;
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
      const hitLink = findClickedLink(clickedLine, externalClick.localX);
      if (hitLink) {
        onOpenUrlRef.current?.(hitLink.url);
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
        if (focused) {
          stepMessage(-1);
        } else {
          scrollBy(2);
        }
        return;
      }
      if (key.downArrow) {
        if (focused) {
          stepMessage(1);
        } else {
          scrollBy(-2);
        }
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
        if (focused && messages.length > 0) {
          setSelectedMsgIdx(0);
        }
        return;
      }
      if (key.end) {
        setScrollOffset(0);
        if (focused && messages.length > 0) {
          setSelectedMsgIdx(messages.length - 1);
        }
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
        stepMessage(-1);
        return;
      }
      if (input === 'n') {
        stepMessage(1);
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
      if (input === 'r' && selectedMsg.role === 'assistant') {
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

  const scrollBadge = clampedOffset > 0 ? ` ↑${clampedOffset}` : '';
  const footerBudget = Math.max(12, innerWidth - scrollBadge.length - 1);
  const footerText = !focused
    ? '↑/↓:scroll  Tab:focus chat'
    : footerBudget >= 70
      ? '↑/↓:msg  j/k:scroll  ←/→:branch  r:regen  e:edit  y:copy  t:think'
      : footerBudget >= 56
        ? '↑/↓:msg ←/→:branch r:regen e:edit y:copy t:think'
        : footerBudget >= 38
          ? '↑/↓:msg ←/→:ver r:regen e:edit y:copy'
          : '↑/↓:msg ←/→ r:regen e:edit';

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
        {visibleLines.map((line) => {
          const isHovered = hoveredLink !== null && hoveredLink.lineKey === line.key;
          return (
            <Box key={line.key} width={innerWidth} height={1}>
              {isHovered && line.renderHovered ? line.renderHovered(hoveredLink) : line.node}
            </Box>
          );
        })}
      </Box>

      {editingId ? (
        <Box borderStyle="single" borderColor="yellow" paddingX={1} width={innerWidth} height={3}>
          <Text color="yellow" bold>
            Edit:{' '}
          </Text>
          <Box width={Math.max(8, innerWidth - 10)} height={1}>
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
              maxWidth={Math.max(8, innerWidth - 10)}
            />
          </Box>
        </Box>
      ) : (
        <Box justifyContent="space-between" width={innerWidth} height={1}>
          <Box width={footerBudget} height={1}>
            <Text dimColor={!focused} color={focused ? 'cyan' : undefined} wrap="truncate-end">
              {footerText}
            </Text>
          </Box>
          {clampedOffset > 0 && (
            <Text color="yellow" bold>
              {scrollBadge}
            </Text>
          )}
        </Box>
      )}
    </Box>
  );
}
