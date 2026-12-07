import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { randomInt } from 'node:crypto';
import chalk from 'chalk';
import { Box, Text, useApp, useInput, useStdout } from 'ink';
import {
  getMessageAttachments,
  getMessageReasoning,
  getMessageText,
  getMessageToolCalls,
  getSiblingsInfo,
  isImageAttachment,
} from '../../api/chatTree.js';
import type { ChatAttachment, ChatMessageNode, ChatObject, ChatSource } from '../../api/types.js';
import {
  SELECTION_CLOSE,
  SELECTION_OPEN,
  displayWidth,
  extractLineLinkSpans,
  highlightAnsiSpan,
  isClickableUrl,
  renderMarkdownLines,
  slicePlainColumns,
  wrapDisplayWidth,
  wrapAnsiLines,
  wrapOsc8,
  type MarkdownCopyButton,
  type MarkdownLinkSpan,
} from '../utils/markdown.js';
import { isSgrMouseInput } from '../utils/mouse.js';
import { useMouse } from '../utils/useMouse.js';
import {
  deleteKittyImage, deleteKittyPlacement, placeKittyImage, renderKittyImage, supportsKittyImages,
  type KittyImage,
} from '../utils/terminalImage.js';
import { computeVisualLines } from '../utils/multiline.js';
import { MultilineTextInput } from './MultilineTextInput.js';

export interface RenderedLine {
  key: string;
  msgIdx?: number;
  links?: MarkdownLinkSpan[];
  copyButton?: MarkdownCopyButton;
  ansi: string;
  gutterCols?: number;
  expandSourcesId?: string;
  collapseSourcesId?: string;
  sourceIdx?: number;
  openUrl?: string;
  imageRow?: boolean;
  imagePreviewKey?: string;
  imageRowIndex?: number;
  traceKey?: string;
  traceOpen?: boolean;
  branchNav?: Array<{
    messageId: string;
    direction: 'prev' | 'next';
    startCol: number;
    endCol: number;
  }>;
  hasSpinner?: boolean;
}

interface ImageRenderRun {
  imageId: number;
  url: string;
  columns: number;
  rows: number;
  controller: AbortController;
  hasPlacement: boolean;
  graphics?: string;
  sourceCrop?: string;
}

interface SourceRange {
  start: number;
  end: number;
  items: Array<{ start: number; end: number }>;
}

interface LinkRange {
  linkIndex: number;
  url: string;
  start: number;
  end: number;
}

const SPINNER_FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'] as const;
const SPINNER_INTERVAL_MS = 100;
const FILE_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function getImagePreviewUrl(attachment: ChatAttachment): string | undefined {
  if (!isImageAttachment(attachment)) return undefined;
  const { id, type, url } = attachment;
  const urlIsFileId = type === 'file' && url === id && FILE_ID_RE.test(id);
  if (url && !urlIsFileId) return url;
  return id && id !== '.' && id !== '..' ? `api/v1/files/${encodeURIComponent(id)}/content` : undefined;
}

function resolveSourceUrl(source: ChatSource | undefined, serverUrl?: string): string {
  const inner = source?.source;
  if (!inner) {
    return '';
  }
  for (const candidate of [inner.url, inner.name, inner.id]) {
    if (candidate && isClickableUrl(candidate)) {
      return candidate;
    }
  }
  const fileId =
    inner.file?.id ??
    (inner.id && FILE_ID_RE.test(inner.id) ? inner.id : undefined) ??
    (inner.url && FILE_ID_RE.test(inner.url) ? inner.url : undefined);
  if (fileId && serverUrl) {
    return `${serverUrl.replace(/\/+$/, '')}/api/v1/files/${encodeURIComponent(fileId)}/content`;
  }
  return '';
}

function wrapLabel(text: string, maxWidth: number): string[] {
  const width = Math.max(4, maxWidth);
  const lines: string[] = [];
  let current = '';
  let currentWidth = 0;
  for (const ch of text) {
    const charWidth = displayWidth(ch);
    if (current && currentWidth + charWidth > width) {
      lines.push(current);
      current = ch;
      currentWidth = charWidth;
    } else {
      current += ch;
      currentWidth += charWidth;
    }
  }
  lines.push(current);
  return lines;
}

export interface HoveredLink {
  lineKey: string;
  startCol: number;
  endCol: number;
  url: string;
}

export interface TextSelection {
  anchorLine: number;
  anchorCol: number;
  focusLine: number;
  focusCol: number;
}

export function normalizeSelection(sel: TextSelection): {
  startLine: number;
  startCol: number;
  endLine: number;
  endCol: number;
} {
  if (
    sel.anchorLine < sel.focusLine ||
    (sel.anchorLine === sel.focusLine && sel.anchorCol <= sel.focusCol)
  ) {
    return {
      startLine: sel.anchorLine,
      startCol: sel.anchorCol,
      endLine: sel.focusLine,
      endCol: sel.focusCol,
    };
  }
  return {
    startLine: sel.focusLine,
    startCol: sel.focusCol,
    endLine: sel.anchorLine,
    endCol: sel.anchorCol,
  };
}

export function getLineSelectionSpan(
  selection: TextSelection,
  lineIdx: number,
  gutterCols = 0,
): { startCol: number; endCol: number } | null {
  const { startLine, startCol, endLine, endCol } = normalizeSelection(selection);
  if (lineIdx < startLine || lineIdx > endLine) {
    return null;
  }
  let lineStart = lineIdx === startLine ? startCol : 0;
  const lineEnd = lineIdx === endLine ? endCol + 1 : Number.POSITIVE_INFINITY;
  if (gutterCols > 0) {
    lineStart = Math.max(gutterCols, lineStart);
  }
  if (lineEnd <= lineStart) {
    return null;
  }
  return { startCol: lineStart, endCol: lineEnd };
}

export function extractSelectedText(
  lines: ReadonlyArray<Pick<RenderedLine, 'ansi' | 'gutterCols' | 'imageRow'>>,
  selection: TextSelection,
): string {
  const { startLine, endLine } = normalizeSelection(selection);
  const from = Math.max(0, startLine);
  const to = Math.min(lines.length - 1, endLine);
  const parts: string[] = [];
  for (let i = from; i <= to; i++) {
    const line = lines[i];
    if (!line || line.imageRow) continue;
    const span = getLineSelectionSpan(selection, i, line.gutterCols ?? 0);
    if (!span) {
      continue;
    }
    parts.push(slicePlainColumns(line.ansi, span.startCol, span.endCol));
  }
  if (parts.every((p) => p.length === 0)) {
    return '';
  }
  return parts.join('\n');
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

function dropTraceOverrides(
  overrides: Map<string, boolean>,
  prefix: string,
): Map<string, boolean> {
  let next: Map<string, boolean> | null = null;
  for (const key of overrides.keys()) {
    if (key.startsWith(prefix)) {
      next ??= new Map(overrides);
      next.delete(key);
    }
  }
  return next ?? overrides;
}

export interface ChatViewProps {
  chatKey: string;
  chat: ChatObject;
  messages: ChatMessageNode[];
  isStreaming: boolean;
  isTemporary?: boolean;
  focused: boolean;
  allowArrowScroll?: boolean;
  editLastMessageOnUp?: boolean;
  onStartEditing?: () => void;
  externalScroll?: { seq: number; delta: number };
  originX?: number;
  originY?: number;
  mouseActive?: boolean;
  serverUrl?: string;
  loadImage?: (url: string, signal: AbortSignal) => Promise<string>;
  width: number;
  height: number;
  onEditUserMessage: (messageId: string, newContent: string) => void;
  onRegenerateMessage: (assistantMessageId: string) => void;
  onSwitchBranch: (messageId: string, direction: 'prev' | 'next') => void;
  onCopyMessage: (content: string) => void;
  onCopySelection?: (content: string) => void;
  onOpenUrl?: (url: string) => void;
}

export function ChatView({
  chatKey,
  chat,
  messages,
  isStreaming,
  isTemporary = false,
  focused,
  allowArrowScroll = false,
  editLastMessageOnUp = false,
  onStartEditing,
  externalScroll,
  originX,
  originY,
  mouseActive = true,
  serverUrl,
  loadImage,
  width,
  height,
  onEditUserMessage,
  onRegenerateMessage,
  onSwitchBranch,
  onCopyMessage,
  onCopySelection,
  onOpenUrl,
}: ChatViewProps): React.JSX.Element {
  const { stdout } = useStdout();
  const { waitUntilRenderFlush } = useApp();
  const [selectedMsgIdx, setSelectedMsgIdx] = useState<number>(Math.max(0, messages.length - 1));
  const [scrollOffset, setScrollOffset] = useState<number>(0);
  const [showReasoning, setShowReasoning] = useState<boolean>(false);
  const [showToolIo, setShowToolIo] = useState<boolean>(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<string>('');
  const [hoveredLink, setHoveredLink] = useState<HoveredLink | null>(null);
  const [selection, setSelection] = useState<TextSelection | null>(null);
  const [expandedSources, setExpandedSources] = useState<Set<string>>(new Set());
  const [sourceFocus, setSourceFocus] = useState<{ messageId: string; sourceIdx: number; scrollOffset: number } | null>(null);
  const [linkFocus, setLinkFocus] = useState<{ messageId: string; linkIndex: number; scrollOffset: number } | null>(null);
  const [traceOverrides, setTraceOverrides] = useState<Map<string, boolean>>(new Map());
  const [imagePreviews, setImagePreviews] = useState<Map<string, { image?: Omit<KittyImage, 'graphics'>; error?: string }>>(new Map());
  const imageRunsRef = useRef(new Map<string, ImageRenderRun>());
  const [spinnerIdx, setSpinnerIdx] = useState(0);
  const markdownCacheRef = useRef<{
    chatKey: string;
    width: number;
    entries: Map<string, { text: string; lines: ReturnType<typeof renderMarkdownLines> }>;
  } | null>(null);
  const lastLoadedKeyRef = useRef<string>('');
  const onOpenUrlRef = useRef(onOpenUrl);
  onOpenUrlRef.current = onOpenUrl;
  const onCopySelectionRef = useRef(onCopySelection);
  onCopySelectionRef.current = onCopySelection;
  const hoveredLinkRef = useRef<HoveredLink | null>(null);
  hoveredLinkRef.current = hoveredLink;
  const selectionRef = useRef<TextSelection | null>(null);
  selectionRef.current = selection;
  const dragRef = useRef<{
    anchorLine: number;
    anchorCol: number;
    focusLine: number;
    focusCol: number;
    dragged: boolean;
    pressLocalX: number;
    pressLocalY: number;
  } | null>(null);

  const safeMsgIdx = Math.min(selectedMsgIdx, Math.max(0, messages.length - 1));
  const selectedMsg = messages[safeMsgIdx];
  const lastEditableMsgIdx = editLastMessageOnUp && !isStreaming
    ? messages.findLastIndex((message) => message.role === 'user')
    : -1;
  const innerWidth = Math.max(24, width - 4);
  const contentWidth = Math.max(20, innerWidth - 4);
  const previewHeight = Math.max(1, Math.min(12, height - 7));
  const canRenderImages = supportsKittyImages(process.env, Boolean((stdout as NodeJS.WriteStream).isTTY));
  const useDirectImagePlacements = Boolean(process.env.ZELLIJ);

  useEffect(() => {
    const expanded = new Map<string, string>();
    for (const message of messages) {
      getMessageAttachments(message).forEach((attachment, index) => {
        const key = `image:${message.id}:${index}`;
        if (!traceOverrides.get(key)) return;
        const url = getImagePreviewUrl(attachment);
        if (url) expanded.set(key, url);
      });
    }
    const runs = imageRunsRef.current;
    for (const [key, run] of runs) {
      if (!canRenderImages || expanded.get(key) !== run.url || run.columns !== contentWidth || run.rows !== previewHeight) {
        run.controller.abort();
        stdout.write(deleteKittyImage(run.imageId));
        runs.delete(key);
        setImagePreviews((prev) => { const next = new Map(prev); next.delete(key); return next; });
      }
    }
    if (!canRenderImages) return;
    for (const [key, url] of expanded) {
      if (runs.has(key)) continue;
      const run: ImageRenderRun = {
        imageId: randomInt(1, 0xffffffff), url,
        columns: contentWidth, rows: previewHeight, controller: new AbortController(), hasPlacement: false,
      };
      runs.set(key, run);
      const dataUrl = run.url.startsWith('data:') ? Promise.resolve(run.url)
        : loadImage ? loadImage(run.url, run.controller.signal)
        : Promise.reject(new Error('This image cannot be loaded.'));
      void dataUrl.then((url) => renderKittyImage(url, {
        columns: run.columns, rows: run.rows, imageId: run.imageId, signal: run.controller.signal,
        placement: useDirectImagePlacements ? 'direct' : 'unicode',
      })).then((preview) => {
        if (run.controller.signal.aborted) return;
        const { graphics, ...image } = preview;
        if (useDirectImagePlacements) run.graphics = graphics;
        stdout.write(graphics);
        setImagePreviews((prev) => new Map(prev).set(key, { image }));
      }).catch((error: unknown) => {
        if (run.controller.signal.aborted) return;
        setImagePreviews((prev) => new Map(prev).set(key, {
          error: error instanceof Error ? error.message : 'Could not preview this image.',
        }));
      });
    }
  }, [messages, traceOverrides, contentWidth, previewHeight, canRenderImages, stdout, useDirectImagePlacements, loadImage]);

  useEffect(() => {
    const runs = imageRunsRef.current;
    return () => {
      for (const run of runs.values()) {
        run.controller.abort();
        stdout.write(deleteKittyImage(run.imageId));
      }
      runs.clear();
    };
  }, [stdout]);

  useEffect(() => {
    if (!isStreaming) {
      setSpinnerIdx(0);
      return;
    }
    const timer = setInterval(() => {
      setSpinnerIdx((prev) => (prev + 1) % SPINNER_FRAMES.length);
    }, SPINNER_INTERVAL_MS);
    return () => {
      clearInterval(timer);
    };
  }, [isStreaming]);

  useEffect(() => {
    if (!focused) {
      setEditingId(null);
    }
  }, [focused]);

  useEffect(() => {
    setScrollOffset(0);
    setSelectedMsgIdx(Math.max(0, messages.length - 1));
    setEditingId(null);
    setExpandedSources(new Set());
    setSourceFocus(null);
    setLinkFocus(null);
    setTraceOverrides(new Map());
    lastLoadedKeyRef.current = messages.length > 0 ? chatKey : '';
  }, [chatKey]);

  useEffect(() => {
    if (messages.length > 0 && lastLoadedKeyRef.current !== chatKey) {
      lastLoadedKeyRef.current = chatKey;
      setSelectedMsgIdx(messages.length - 1);
      setScrollOffset(0);
    }
  }, [chatKey, messages.length]);

  const { renderedLines, messageRanges, sourceRanges, selectedLinks } = useMemo(() => {
    const links = new Map<number, LinkRange>();
    const cachedMarkdown = markdownCacheRef.current;
    const previousMarkdown = cachedMarkdown?.chatKey === chatKey && cachedMarkdown.width === contentWidth
      ? cachedMarkdown.entries
      : undefined;
    const nextMarkdown = new Map<string, { text: string; lines: ReturnType<typeof renderMarkdownLines> }>();
    markdownCacheRef.current = { chatKey, width: contentWidth, entries: nextMarkdown };

    if (messages.length === 0) {
      const emptyLines: RenderedLine[] = isTemporary
        ? [
            { key: 'empty-0', ansi: '' },
            {
              key: 'empty-1',
              ansi: `  ${chalk.bold.cyan('◆ OpenWebCLI')} ${chalk.bold.yellow('(Temporary)')}`,
            },
            {
              key: 'empty-2',
              ansi: `  ${chalk.dim('Not saved to chat history.')}`,
            },
            { key: 'empty-3', ansi: '' },
            {
              key: 'empty-4',
              ansi: `  ${chalk.green.bold('Ctrl+P')} models  ${chalk.cyan.bold('Ctrl+K')} commands  ${chalk.yellow.bold('Ctrl+T')} exit temp`,
            },
            {
              key: 'empty-5',
              ansi: `  ${chalk.magenta.bold('/knowledge')} RAG  ${chalk.blue.bold('/tools')} tools  ${chalk.gray.bold('Ctrl+V')} image`,
            },
          ]
        : [
            { key: 'empty-0', ansi: '' },
            {
              key: 'empty-1',
              ansi: `  ${chalk.bold.cyan('◆ OpenWebCLI')}`,
            },
            { key: 'empty-2', ansi: '' },
            {
              key: 'empty-3',
              ansi: `  ${chalk.green.bold('Ctrl+P')} models  ${chalk.cyan.bold('Ctrl+K')} commands  ${chalk.yellow.bold('Ctrl+T')} temp`,
            },
            {
              key: 'empty-4',
              ansi: `  ${chalk.magenta.bold('/knowledge')} RAG  ${chalk.blue.bold('/tools')} tools  ${chalk.gray.bold('Ctrl+V')} image`,
            },
          ];
      return {
        renderedLines: emptyLines,
        messageRanges: [] as Array<{ start: number; end: number }>,
        sourceRanges: new Map<string, SourceRange>(),
        selectedLinks: [],
      };
    }

    const lines: RenderedLine[] = [];
    const ranges: Array<{ start: number; end: number }> = [];
    const sourceRanges = new Map<string, SourceRange>();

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
      const roleChalk = isUser ? chalk.cyan : isAssistant ? chalk.green : chalk.yellow;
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

      const prefixStyled = (isSelected ? chalk.yellow : roleChalk).bold(
        isSelected ? '▶ ' : `${roleGlyph} `,
      );
      const tagStyled = isSelected
        ? roleChalk.bold.inverse(` ${roleTag} `)
        : roleChalk.bold(` ${roleTag} `);
      const branchStyled = branchLabel ? chalk.magenta.bold(branchLabel) : '';
      const ruleStyled = chalk.dim(` ${'─'.repeat(ruleWidth)} `);
      const timeStyled = timeLabel ? chalk.dim(timeLabel) : '';

      const branchStartCol = displayWidth(`${prefixStyled}${tagStyled}`);
      const isGeneratingMsg = isStreaming && idx === messages.length - 1 && isAssistant;
      lines.push({
        key: `${msg.id}:hdr`,
        msgIdx: idx,
        branchNav: branchLabel
          ? (['prev', 'next'] as const).map((direction, arrowIdx) => ({
              messageId: msg.id,
              direction,
              startCol: branchStartCol + 2 + arrowIdx * 2,
              endCol: branchStartCol + 3 + arrowIdx * 2,
            }))
          : undefined,
        hasSpinner: isGeneratingMsg && !isSelected,
        ansi: `${prefixStyled}${tagStyled}${branchStyled}${ruleStyled}${timeStyled}`,
      });

      const attachments = getMessageAttachments(msg);
      if (attachments.length > 0) {
        attachments.forEach((attachment, fileIdx) => {
          const canPreview = Boolean(getImagePreviewUrl(attachment));
          const name = attachment.name ?? attachment.id ?? 'Image';
          const traceKey = `image:${msg.id}:${fileIdx}`;
          const isOpen = traceOverrides.get(traceKey) ?? false;
          lines.push({
            key: `${msg.id}:files-${fileIdx}`,
            msgIdx: idx,
            traceKey: canPreview ? traceKey : undefined,
            traceOpen: isOpen,
            ansi: chalk.magenta(`  ${canPreview && isOpen ? '┌─' : '📎'} ${isAssistant && canPreview ? 'Generated' : 'Attached'}: ${canPreview ? chalk.underline(name) : name}`),
          });
          if (!canPreview || !isOpen) return;
          const preview = imagePreviews.get(traceKey);
          if (preview?.image) {
            preview.image.lines.forEach((line, row) => lines.push({
              key: `${traceKey}:${row}`, msgIdx: idx, gutterCols: 4, imageRow: true,
              imagePreviewKey: traceKey, imageRowIndex: row,
              ansi: `${chalk.magenta.dim('  │ ')}${line}`,
            }));
          } else {
            lines.push({
              key: `${traceKey}:status`, msgIdx: idx, gutterCols: 4,
              ansi: chalk.magenta.dim(`  │ ${canRenderImages ? preview?.error ?? 'Loading image...' : 'Image previews require a Kitty-compatible terminal.'}`),
            });
          }
          lines.push({
            key: `${traceKey}:close`, msgIdx: idx, traceKey, traceOpen: true,
            ansi: chalk.magenta.dim('  └────────────'),
          });
        });
      }

      if (msg.statusHistory && msg.statusHistory.length > 0) {
        const lastStatus = msg.statusHistory[msg.statusHistory.length - 1];
        if (lastStatus?.description) {
          lines.push({
            key: `${msg.id}:status`,
            msgIdx: idx,
            ansi: chalk.blue.italic(`  ↻ ${lastStatus.description}`),
          });
        }
      }

      const toolCalls = getMessageToolCalls(msg);
      if (toolCalls.length > 0) {
        toolCalls.forEach((tc, tcIdx) => {
          const statusPart = tc.status ? chalk.dim(` (${tc.status})`) : '';
          const traceKey = `tool:${msg.id}:${tcIdx}`;
          const isOpen = traceOverrides.get(traceKey) ?? showToolIo;
          if (!isOpen) {
            lines.push({
              key: `${msg.id}:tool-${tcIdx}`,
              msgIdx: idx,
              traceKey,
              traceOpen: false,
              ansi: `${chalk.magenta('  ⚙ Tool: ')}${chalk.magenta.bold(tc.name)}${statusPart}`,
            });
            return;
          }
          lines.push({
            key: `${msg.id}:tool-${tcIdx}`,
            msgIdx: idx,
            traceKey,
            traceOpen: true,
            ansi: `${chalk.magenta.dim('  ┌─ ')}${chalk.magenta.bold(tc.name)}${statusPart}`,
          });
          const details: Array<{ label: string; text: string }> = [];
          if (tc.input !== undefined) details.push({ label: 'input', text: tc.input });
          if (tc.output !== undefined) details.push({ label: 'output', text: tc.output });
          if (details.length === 0) {
            lines.push({
              key: `${msg.id}:tool-${tcIdx}-empty`,
              msgIdx: idx,
              gutterCols: 4,
              ansi: chalk.magenta.dim('  │ (no input or output)'),
            });
          }
          details.forEach((detail) => {
            const continuation = chalk.magenta.dim(
              `  │ ${' '.repeat(detail.label.length + 1)}`,
            );
            detail.text.split('\n').forEach((detailLine, lineIdx) => {
              const prefix = lineIdx === 0
                ? `${chalk.magenta.dim('  │ ')}${chalk.magenta(detail.label)} `
                : continuation;
              wrapAnsiLines(detailLine, Math.max(2, innerWidth - displayWidth(prefix))).forEach((chunk, chunkIdx) => {
                lines.push({
                  key: `${msg.id}:tool-${tcIdx}-${detail.label}-${lineIdx}-${chunkIdx}`,
                  msgIdx: idx,
                  gutterCols: 4,
                  ansi: `${chunkIdx === 0 ? prefix : continuation}${chunk}`,
                });
              });
            });
          });
          lines.push({
            key: `${msg.id}:tool-${tcIdx}-close`,
            msgIdx: idx,
            traceKey,
            traceOpen: true,
            ansi: chalk.magenta.dim('  └────────────'),
          });
        });
      }

      const reasoningText = getMessageReasoning(msg);
      if (reasoningText) {
        const traceKey = `think:${msg.id}`;
        const isOpen = traceOverrides.get(traceKey) ?? showReasoning;
        if (isOpen) {
          lines.push({
            key: `${msg.id}:think-open`,
            msgIdx: idx,
            traceKey,
            traceOpen: true,
            ansi: chalk.yellow.dim('  ┌─ thinking'),
          });
          reasoningText.split('\n').forEach((rLine, rIdx) => {
            wrapAnsiLines(chalk.dim.italic(rLine), innerWidth - 4).forEach((chunk, chunkIdx) => {
              lines.push({
                key: `${msg.id}:think-${rIdx}-${chunkIdx}`,
                msgIdx: idx,
                gutterCols: 4,
                ansi: `${chalk.yellow.dim('  │ ')}${chunk}`,
              });
            });
          });
          lines.push({
            key: `${msg.id}:think-close`,
            msgIdx: idx,
            traceKey,
            traceOpen: true,
            ansi: chalk.yellow.dim('  └────────────'),
          });
        } else {
          lines.push({
            key: `${msg.id}:think-hidden`,
            msgIdx: idx,
            traceKey,
            traceOpen: false,
            ansi: chalk.yellow.dim.italic(
              `  ◇ Thinking (${reasoningText.length} chars — press t or click to expand)`,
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

      if (displayText) {
        const cached = previousMarkdown?.get(msg.id);
        const formattedLines = cached?.text === displayText
          ? cached.lines
          : renderMarkdownLines(displayText, contentWidth);
        nextMarkdown.set(msg.id, { text: displayText, lines: formattedLines });
        const bodyGutter = roleChalk.dim('  │ ');
        formattedLines.forEach((mdLine, lineIdx) => {
          if (isSelected) {
            for (const { linkIndex, url } of mdLine.links) {
              if (linkIndex === undefined) continue;
              const link = links.get(linkIndex);
              if (link?.url === url) {
                link.end = lines.length;
              } else if (!link && isClickableUrl(url)) {
                links.set(linkIndex, { linkIndex, url, start: lines.length, end: lines.length });
              }
            }
          }
          const shiftedLinks =
            mdLine.links.length > 0
              ? mdLine.links.map((s) => ({
                  ...s,
                  startCol: s.startCol + 4,
                  endCol: s.endCol + 4,
                }))
              : undefined;
          lines.push({
            key: `${msg.id}:body-${lineIdx}`,
            msgIdx: idx,
            links: shiftedLinks,
            copyButton: mdLine.copyButton ? {
              ...mdLine.copyButton,
              startCol: mdLine.copyButton.startCol + 4,
              endCol: mdLine.copyButton.endCol + 4,
            } : undefined,
            gutterCols: 4,
            ansi: `${bodyGutter}${mdLine.text}`,
          });
        });
      }
      if (!errorText && isStreaming && idx === messages.length - 1) {
        lines.push({
          key: `${msg.id}:gen`,
          msgIdx: idx,
          gutterCols: 4,
          hasSpinner: true,
          ansi: `${roleChalk.dim('  │ ')}${roleChalk.bold('◆')}`,
        });
      }

      if (msg.sources && msg.sources.length > 0) {
        const collapsedLimit = 5;
        const sourceParts = msg.sources.slice(0, collapsedLimit).map((s) => {
          const label = s.source?.name ?? s.source?.url ?? s.source?.id ?? 'source';
          const url = resolveSourceUrl(s, serverUrl);
          return isClickableUrl(url) ? wrapOsc8(chalk.underline.blue(label), url) : chalk.blue(label);
        });
        const sourceBody = sourceParts.join(chalk.blue(' · '));
        const needsExpand =
          msg.sources.length > collapsedLimit ||
          displayWidth(`${chalk.blue('  Sources: ')}${sourceBody}`) > innerWidth;
        const sourceLineText = `${chalk.blue(needsExpand ? '  ▸ Sources: ' : '  Sources: ')}${sourceBody}`;
        if (expandedSources.has(msg.id)) {
          const sourceStart = lines.length;
          const items: SourceRange['items'] = [];
          lines.push({
            key: `${msg.id}:sources-header`,
            msgIdx: idx,
            collapseSourcesId: msg.id,
            ansi: chalk.blue('  Sources:'),
          });
          msg.sources.forEach((source, sourceIdx) => {
            const itemStart = lines.length;
            const label =
              source.source?.name ?? source.source?.url ?? source.source?.id ?? 'source';
            const url = resolveSourceUrl(source, serverUrl);
            wrapLabel(label, innerWidth - 4).forEach((chunk, chunkIdx) => {
              const prefix = chunkIdx === 0 ? '  • ' : '    ';
              const styledLabel = isClickableUrl(url)
                ? wrapOsc8(chalk.underline.blue(chunk), url)
                : chalk.blue(chunk);
              const ansi = `${chalk.blue(prefix)}${styledLabel}`;
              const links = extractLineLinkSpans(ansi);
              lines.push({
                key: `${msg.id}:source-${sourceIdx}-${chunkIdx}`,
                msgIdx: idx,
                sourceIdx,
                links: links.length > 0 ? links : undefined,
                openUrl: isClickableUrl(url) ? url : undefined,
                ansi,
              });
            });
            items.push({ start: itemStart, end: lines.length - 1 });
          });
          sourceRanges.set(msg.id, { start: sourceStart, end: lines.length - 1, items });
        } else {
          const sourceLinks = extractLineLinkSpans(sourceLineText);
          lines.push({
            key: `${msg.id}:sources`,
            msgIdx: idx,
            links: sourceLinks.length > 0 ? sourceLinks : undefined,
            expandSourcesId: needsExpand ? msg.id : undefined,
            ansi: sourceLineText,
          });
        }
      }

      if (msg.usage?.total_tokens) {
        lines.push({
          key: `${msg.id}:usage`,
          msgIdx: idx,
          ansi: chalk.dim(`  tokens: ${msg.usage.total_tokens}`),
        });
      }

      if (errorText) {
        const errorLabel = '  ✖ Error: ';
        const errorWidth = Math.max(10, innerWidth - errorLabel.length);
        wrapDisplayWidth(errorText, errorWidth).forEach((line, lineIdx) => {
          lines.push({
            key: `${msg.id}:err-${lineIdx}`,
            msgIdx: idx,
            ansi:
              lineIdx === 0
                ? `${chalk.red.bold(errorLabel)}${chalk.red(line)}`
                : `${' '.repeat(errorLabel.length)}${chalk.red(line)}`,
          });
        });
      }

      const end = lines.length - 1;
      ranges.push({ start, end });
      lines.push({ key: `${msg.id}:gap`, msgIdx: idx, ansi: '' });
    });

    return { renderedLines: lines, messageRanges: ranges, sourceRanges, selectedLinks: [...links.values()] };
  }, [
    chatKey,
    messages,
    focused,
    safeMsgIdx,
    chat,
    showReasoning,
    showToolIo,
    traceOverrides,
    innerWidth,
    contentWidth,
    isStreaming,
    isTemporary,
    expandedSources,
    serverUrl,
    imagePreviews,
    canRenderImages,
  ]);

  const editWidth = Math.max(8, innerWidth - 10);
  const editRows = editingId
    ? Math.max(1, Math.min(6, height - 6, computeVisualLines(editDraft, editWidth - 1).length))
    : 1;
  const viewportHeight = editingId
    ? Math.max(1, height - editRows - 4)
    : Math.max(4, height - 3);
  const maxOffset = Math.max(0, renderedLines.length - viewportHeight);
  const clampedOffset = Math.min(scrollOffset, maxOffset);
  const startLine = Math.max(0, renderedLines.length - viewportHeight - clampedOffset);
  const visibleLines = renderedLines.slice(startLine, startLine + viewportHeight);
  const activeSourceRange = focused && sourceFocus && sourceFocus.messageId === selectedMsg?.id
    ? sourceRanges.get(sourceFocus.messageId)
    : undefined;
  const activeSourceIdx = Math.min(sourceFocus?.sourceIdx ?? 0, (activeSourceRange?.items.length ?? 1) - 1);
  const activeSourceItem = activeSourceRange?.items[activeSourceIdx];
  const activeLinkPosition = focused && !editingId && linkFocus && linkFocus.messageId === selectedMsg?.id
    ? selectedLinks.findIndex((link) => link.linkIndex === linkFocus.linkIndex)
    : -1;
  const activeLink = selectedLinks[activeLinkPosition];

  useEffect(() => {
    if (!sourceFocus) return;
    if (!activeSourceRange || !activeSourceItem) {
      setSourceFocus(null);
      return;
    }
    setScrollOffset((offset) => {
      const minStart = Math.min(activeSourceRange.start, maxOffset);
      const maxStart = Math.min(Math.max(activeSourceRange.start, activeSourceRange.end - viewportHeight + 1), maxOffset);
      let nextStart = maxOffset - Math.min(offset, maxOffset);
      if (activeSourceItem.start < nextStart) {
        nextStart = activeSourceItem.start;
      } else if (activeSourceItem.end >= nextStart + viewportHeight) {
        nextStart = Math.min(activeSourceItem.start, activeSourceItem.end - viewportHeight + 1);
      }
      return maxOffset - Math.max(minStart, Math.min(maxStart, nextStart));
    });
  }, [sourceFocus, focused, selectedMsg?.id, activeSourceRange?.start, activeSourceRange?.end,
    activeSourceItem?.start, activeSourceItem?.end, viewportHeight, maxOffset]);

  useEffect(() => {
    if (!linkFocus) return;
    if (!activeLink) {
      setLinkFocus(null);
      return;
    }
    setScrollOffset((offset) => {
      const currentStart = maxOffset - Math.min(offset, maxOffset);
      const firstStart = Math.max(0, activeLink.end - viewportHeight + 1);
      const nextStart = Math.min(activeLink.start, Math.max(firstStart, currentStart));
      return maxOffset - Math.min(maxOffset, nextStart);
    });
  }, [linkFocus, activeLink?.start, activeLink?.end, viewportHeight, maxOffset]);

  const visibleLinesRef = useRef(visibleLines);
  visibleLinesRef.current = visibleLines;
  const renderedLinesRef = useRef(renderedLines);
  renderedLinesRef.current = renderedLines;
  const startLineRef = useRef(startLine);
  startLineRef.current = startLine;
  const innerWidthRef = useRef(innerWidth);
  innerWidthRef.current = innerWidth;
  const clampedOffsetRef = useRef(clampedOffset);
  clampedOffsetRef.current = clampedOffset;
  const viewportHeightRef = useRef(viewportHeight);
  viewportHeightRef.current = viewportHeight;
  const editingIdRef = useRef(editingId);
  editingIdRef.current = editingId;

  const imageLayoutKey = JSON.stringify(visibleLines.flatMap((line, index) =>
    line.imagePreviewKey === undefined ? [] : [[line.imagePreviewKey, index, line.imageRowIndex]],
  ));

  useLayoutEffect(() => {
    if (!useDirectImagePlacements) return;
    let cancelled = false;
    void (async () => {
      // Zellij accepts image placements but rejects Kitty's Unicode placeholders.
      await waitUntilRenderFlush();
      if (cancelled) return;
      const visibleImages = new Map<string, { firstLine: number; firstRow: number; rows: number }>();
      if (originX !== undefined && originY !== undefined) {
        visibleLinesRef.current.forEach((line, index) => {
          if (line.imagePreviewKey === undefined || line.imageRowIndex === undefined) return;
          const group = visibleImages.get(line.imagePreviewKey);
          if (group) group.rows += 1;
          else visibleImages.set(line.imagePreviewKey, { firstLine: index, firstRow: line.imageRowIndex, rows: 1 });
        });
      }
      for (const [key, run] of imageRunsRef.current) {
        const visible = visibleImages.get(key);
        const image = imagePreviews.get(key)?.image;
        if (!visible || !image || originX === undefined || originY === undefined) {
          if (run.hasPlacement) stdout.write(deleteKittyPlacement(run.imageId));
          run.hasPlacement = false;
          continue;
        }
        const sourceY = Math.floor(visible.firstRow * image.pixelHeight / image.rows);
        const sourceEnd = Math.floor((visible.firstRow + visible.rows) * image.pixelHeight / image.rows);
        const sourceCrop = `${sourceY}:${sourceEnd}`;
        if (run.sourceCrop !== undefined && run.sourceCrop !== sourceCrop && run.graphics) {
          // Zellij caches scaled pixels by size, so a different crop needs fresh image data.
          stdout.write(deleteKittyImage(run.imageId) + run.graphics);
        }
        run.sourceCrop = sourceCrop;
        stdout.write(placeKittyImage({
          imageId: run.imageId, columns: image.columns, rows: visible.rows,
          x: originX + 5, y: originY + visible.firstLine,
          pixelWidth: image.pixelWidth, pixelHeight: image.pixelHeight,
          sourceY, sourceHeight: Math.max(1, sourceEnd - sourceY),
        }));
        run.hasPlacement = true;
      }
    })();
    return () => {
      cancelled = true;
      // Remove overlays before Ink scrolls or replaces their underlying text rows.
      for (const run of imageRunsRef.current.values()) {
        if (run.hasPlacement) stdout.write(deleteKittyPlacement(run.imageId));
        run.hasPlacement = false;
      }
    };
  }, [imageLayoutKey, imagePreviews, originX, originY, stdout, waitUntilRenderFlush, useDirectImagePlacements]);

  useEffect(() => {
    setHoveredLink(null);
    setSelection(null);
    dragRef.current = null;
  }, [chatKey, clampedOffset, mouseActive]);

  useMouse(
    (evt) => {
      if (originX === undefined || originY === undefined) {
        return;
      }
      const localX = evt.x - originX;
      const localY = evt.y - originY;
      const visLen = visibleLinesRef.current.length;

      const clampToCell = (lx: number, ly: number) => {
        const clampedVisIdx =
          visLen > 0 ? Math.max(0, Math.min(visLen - 1, ly - 1)) : 0;
        const absLine = startLineRef.current + clampedVisIdx;
        const textCol = Math.max(0, Math.min(Math.max(0, innerWidthRef.current - 1), lx - 2));
        return { absLine, textCol };
      };

      if (evt.action === 'press' && evt.button === 0) {
        if (localX < 0 || localX >= width || localY < 0 || localY >= height) {
          return;
        }
        if (
          !editingIdRef.current &&
          localY === height - 2 &&
          clampedOffsetRef.current > 0 &&
          localX >= width - 10
        ) {
          setScrollOffset(0);
          dragRef.current = null;
          setSelection(null);
          return;
        }
        if (localY < 1 || localY > viewportHeightRef.current) {
          dragRef.current = null;
          if (selectionRef.current !== null) {
            setSelection(null);
          }
          return;
        }
        if (localY >= 1 && localY <= visLen) {
          const clickedLine = visibleLinesRef.current[localY - 1];
          if (clickedLine?.msgIdx !== undefined) {
            setSelectedMsgIdx(clickedLine.msgIdx);
          }
        }
        if (visLen > 0) {
          const { absLine, textCol } = clampToCell(localX, localY);
          dragRef.current = {
            anchorLine: absLine,
            anchorCol: textCol,
            focusLine: absLine,
            focusCol: textCol,
            dragged: false,
            pressLocalX: localX,
            pressLocalY: localY,
          };
          if (selectionRef.current !== null) {
            setSelection(null);
          }
        }
        return;
      }

      if (evt.action === 'motion') {
        const drag = dragRef.current;
        if (drag !== null) {
          const { absLine, textCol } = clampToCell(localX, localY);
          if (absLine !== drag.focusLine || textCol !== drag.focusCol) {
            drag.focusLine = absLine;
            drag.focusCol = textCol;
            if (absLine !== drag.anchorLine || textCol !== drag.anchorCol) {
              drag.dragged = true;
            }
            if (drag.dragged) {
              if (hoveredLinkRef.current !== null) {
                setHoveredLink(null);
              }
              setSelection({
                anchorLine: drag.anchorLine,
                anchorCol: drag.anchorCol,
                focusLine: absLine,
                focusCol: textCol,
              });
            }
          }
          return;
        }

        let nextHover: HoveredLink | null = null;
        if (localX >= 0 && localX < width && localY >= 1 && localY <= visLen) {
          const line = visibleLinesRef.current[localY - 1];
          const textCol = localX - 2;
          const action = [...(line?.branchNav ?? []), line?.copyButton].find((span) =>
            span && textCol >= span.startCol && textCol < span.endCol);
          const actionSpan =
            action
              ? {
                  startCol: action.startCol,
                  endCol: action.endCol,
                  url: '',
                }
              : undefined;
          const hitLink = findClickedLink(line, localX);
          const hoverSpan =
            hitLink ??
            actionSpan ??
            (line?.openUrl
              ? { startCol: 0, endCol: displayWidth(line.ansi), url: line.openUrl }
              : undefined);
          if (line && hoverSpan && !hitLink?.clickOnly) {
            nextHover = {
              lineKey: line.key,
              startCol: hoverSpan.startCol,
              endCol: hoverSpan.endCol,
              url: hoverSpan.url,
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
        return;
      }

      if (evt.action === 'release' && evt.button === 0) {
        const drag = dragRef.current;
        if (drag === null) {
          return;
        }
        dragRef.current = null;

        if (drag.dragged) {
          const { absLine, textCol } = clampToCell(localX, localY);
          const finalSel: TextSelection = {
            anchorLine: drag.anchorLine,
            anchorCol: drag.anchorCol,
            focusLine: absLine,
            focusCol: textCol,
          };
          setSelection(null);
          const text = extractSelectedText(renderedLinesRef.current, finalSel);
          if (text.length > 0) {
            onCopySelectionRef.current?.(text);
          }
          return;
        }

        setSelection(null);
        if (drag.pressLocalY >= 1 && drag.pressLocalY <= visLen) {
          const clickedLine = visibleLinesRef.current[drag.pressLocalY - 1];
          const button = clickedLine?.copyButton;
          const col = drag.pressLocalX - 2;
          if (button && col >= button.startCol && col < button.endCol) {
            onCopyMessage(button.content);
            return;
          }
          if (clickedLine?.branchNav && !isStreaming) {
            const nav = clickedLine.branchNav.find((arrow) => col >= arrow.startCol && col < arrow.endCol);
            if (nav) {
              onSwitchBranch(nav.messageId, nav.direction);
              return;
            }
          }
          if (clickedLine?.traceKey) {
            const key = clickedLine.traceKey;
            const nextOpen = !(clickedLine.traceOpen ?? false);
            setTraceOverrides((prev) => {
              const next = new Map(prev);
              next.set(key, nextOpen);
              return next;
            });
            return;
          }
          if (clickedLine?.collapseSourcesId) {
            const messageId = clickedLine.collapseSourcesId;
            setExpandedSources((prev) => {
              if (!prev.has(messageId)) {
                return prev;
              }
              const next = new Set(prev);
              next.delete(messageId);
              return next;
            });
            return;
          }
          if (clickedLine?.expandSourcesId) {
            const hit = findClickedLink(clickedLine, drag.pressLocalX);
            if (hit) {
              onOpenUrlRef.current?.(hit.url);
              return;
            }
            const messageId = clickedLine.expandSourcesId;
            setExpandedSources((prev) => {
              if (prev.has(messageId)) {
                return prev;
              }
              const next = new Set(prev);
              next.add(messageId);
              return next;
            });
            return;
          }
          if (clickedLine?.openUrl) {
            onOpenUrlRef.current?.(clickedLine.openUrl);
            return;
          }
          const hitLink = findClickedLink(clickedLine, drag.pressLocalX);
          if (hitLink) {
            onOpenUrlRef.current?.(hitLink.url);
          }
        }
      }
    },
    { isActive: mouseActive && originX !== undefined && originY !== undefined },
  );

  const scrollBy = (delta: number) => {
    setScrollOffset((s) => Math.max(0, Math.min(maxOffset, Math.min(s, maxOffset) + delta)));
  };

  const stepSource = (delta: -1 | 1) => {
    if (!activeSourceRange) return;
    if (delta === -1 && activeSourceItem && activeSourceItem.start < startLine) {
      scrollBy(1);
      return;
    }
    if (delta === 1 && activeSourceItem && activeSourceItem.end >= startLine + viewportHeight) {
      scrollBy(-1);
      return;
    }
    setSourceFocus((prev) => {
      if (!prev) return prev;
      const sourceIdx = Math.max(0, Math.min(activeSourceRange.items.length - 1, prev.sourceIdx + delta));
      return sourceIdx === prev.sourceIdx ? prev : { ...prev, sourceIdx };
    });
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

  useInput(
    (input, key) => {
      if (isSgrMouseInput(input) || key.eventType === 'release') {
        return;
      }

      if (key.escape && selectionRef.current !== null) {
        dragRef.current = null;
        setSelection(null);
        return;
      }

      if (editingId) {
        if (key.escape) {
          setEditingId(null);
        }
        return;
      }

      if (
        key.upArrow && !focused && lastEditableMsgIdx >= 0 &&
        !key.ctrl && !key.meta && !key.shift && !key.super
      ) {
        const message = messages[lastEditableMsgIdx]!;
        setSelectedMsgIdx(lastEditableMsgIdx);
        setEditingId(message.id);
        setEditDraft(getMessageText(message));
        onStartEditing?.();
        return;
      }

      const toggleLinks = (input === 'l' || input === 'L') && !key.ctrl && !key.meta && !key.super;
      if (activeLink && linkFocus && (key.escape || toggleLinks)) {
        setLinkFocus(null);
        setScrollOffset(linkFocus.scrollOffset);
        return;
      }
      const firstLink = selectedLinks[0];
      if (focused && toggleLinks && selectedMsg && firstLink) {
        setSourceFocus(null);
        setLinkFocus({ messageId: selectedMsg.id, linkIndex: firstLink.linkIndex, scrollOffset: clampedOffset });
        return;
      }
      if (activeLink && (key.upArrow || key.downArrow)) {
        if (key.upArrow && activeLink.start < startLine) {
          scrollBy(1);
        } else if (key.downArrow && activeLink.end >= startLine + viewportHeight) {
          scrollBy(-1);
        } else {
          const nextLink = selectedLinks[activeLinkPosition + (key.upArrow ? -1 : 1)];
          if (nextLink && linkFocus) {
            setLinkFocus({ ...linkFocus, linkIndex: nextLink.linkIndex });
          }
        }
        return;
      }
      if (activeLink && key.return) {
        onOpenUrlRef.current?.(activeLink.url);
        return;
      }
      if (activeSourceRange && (key.upArrow || key.downArrow)) {
        stepSource(key.upArrow ? -1 : 1);
        return;
      }
      if (activeSourceRange && key.return) {
        const url = resolveSourceUrl(selectedMsg?.sources?.[activeSourceIdx], serverUrl);
        if (isClickableUrl(url)) onOpenUrlRef.current?.(url);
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
      if (input === 't' && !key.ctrl && !key.meta && !key.super) {
        setShowReasoning((v) => !v);
        setTraceOverrides((prev) => dropTraceOverrides(prev, 'think:'));
        return;
      }
      if (input === 'd') {
        setShowToolIo((v) => !v);
        setTraceOverrides((prev) => dropTraceOverrides(prev, 'tool:'));
        return;
      }
      if (input === 's') {
        if (selectedMsg?.sources && selectedMsg.sources.length > 0) {
          const previousOffset = linkFocus?.scrollOffset ?? clampedOffset;
          if (linkFocus) {
            setLinkFocus(null);
            setScrollOffset(previousOffset);
          }
          if (expandedSources.has(selectedMsg.id)) {
            if (sourceFocus?.messageId === selectedMsg.id) {
              setScrollOffset(sourceFocus.scrollOffset);
            }
            setSourceFocus(null);
          } else {
            setSourceFocus({ messageId: selectedMsg.id, sourceIdx: 0, scrollOffset: previousOffset });
          }
          setExpandedSources((prev) => {
            const next = new Set(prev);
            if (next.has(selectedMsg.id)) {
              next.delete(selectedMsg.id);
            } else {
              next.add(selectedMsg.id);
            }
            return next;
          });
        }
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
      if ((input === 'c' || input === 'y') && !key.ctrl && !key.meta) {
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

  const spinnerChar = SPINNER_FRAMES[spinnerIdx] ?? SPINNER_FRAMES[0];
  const scrollBadge = clampedOffset > 0 ? ` ↑${clampedOffset}` : '';
  const streamBadgeWidth = isStreaming ? (clampedOffset > 0 ? 2 : 1) : 0;
  const footerBudget = Math.max(12, innerWidth - scrollBadge.length - streamBadgeWidth - 1);
  const sourceHint = selectedMsg?.sources?.length ? ' s:src' : '';
  const linkHint = selectedLinks.length > 0 ? ' l:links' : '';
  const messageFooterBudget = footerBudget - sourceHint.length - linkHint.length;
  const footerText = activeLink
    ? footerBudget >= 26 ? '↑/↓:links Enter:open l:exit' : '↑/↓ Enter:open'
    : activeSourceRange
    ? footerBudget >= 33 ? '↑/↓:sources Enter:open s:collapse' : '↑/↓:sources s:collapse'
    : !focused
      ? lastEditableMsgIdx >= 0
        ? '↑:edit last  ↓:scroll  Tab:focus chat'
        : '↑/↓:scroll  Tab:focus chat'
      : `↑/↓:msg${sourceHint}${linkHint} ${messageFooterBudget >= 64
        ? 'j/k:scroll ←/→:branch r:regen e:edit c:copy t:think d:tool'
        : messageFooterBudget >= 56
          ? '←/→:branch r:regen e:edit c:copy t:think d:tool'
          : messageFooterBudget >= 44
            ? '←/→:ver r:regen e:edit c:copy d:tool'
            : '←/→ r:regen e:edit'}`;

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
        {visibleLines.map((line, visIdx) => {
          let displayAnsi = line.ansi;
          if (isStreaming && line.hasSpinner) {
            displayAnsi = displayAnsi.replace('◆', spinnerChar);
          }
          if (activeSourceRange && line.msgIdx === safeMsgIdx && line.sourceIdx === activeSourceIdx) {
            displayAnsi = highlightAnsiSpan(displayAnsi, 4, displayWidth(displayAnsi));
          }
          if (activeLink && line.msgIdx === safeMsgIdx && line.links) {
            for (const link of line.links) {
              if (link.linkIndex === activeLink.linkIndex && link.url === activeLink.url) {
                displayAnsi = highlightAnsiSpan(displayAnsi, link.startCol, link.endCol);
              }
            }
          }
          if (hoveredLink !== null && hoveredLink.lineKey === line.key) {
            displayAnsi = highlightAnsiSpan(displayAnsi, hoveredLink.startCol, hoveredLink.endCol);
          }
          if (selection !== null && !line.imageRow) {
            const selSpan = getLineSelectionSpan(
              selection,
              startLine + visIdx,
              line.gutterCols ?? 0,
            );
            if (selSpan) {
              displayAnsi = highlightAnsiSpan(
                displayAnsi,
                selSpan.startCol,
                selSpan.endCol,
                SELECTION_OPEN,
                SELECTION_CLOSE,
              );
            }
          }
          return (
            <Box key={line.key} width={innerWidth} height={1}>
              <Text wrap="truncate-end">{displayAnsi || ' '}</Text>
            </Box>
          );
        })}
      </Box>

      {editingId ? (
        <Box borderStyle="single" borderColor="yellow" paddingX={1} width={innerWidth} height={editRows + 2} flexShrink={0}>
          <Text color="yellow" bold>
            Edit:{' '}
          </Text>
          <Box width={editWidth} height={editRows}>
            <MultilineTextInput
              value={editDraft}
              onChange={setEditDraft}
              onSubmit={(val) => {
                const content = val.includes('\n') ? val : val.trim();
                if (content.trim()) {
                  onEditUserMessage(editingId, content);
                }
                setEditingId(null);
              }}
              focus={focused}
              mode="chat"
              width={editWidth}
              height={editRows}
            />
          </Box>
        </Box>
      ) : (
        <Box justifyContent="space-between" width={innerWidth} height={1}>
          <Box width={footerBudget} height={1}>
            <Text
              dimColor={!focused}
              color={focused ? 'cyan' : undefined}
              wrap="truncate-end"
            >
              {footerText}
            </Text>
          </Box>
          {(isStreaming || clampedOffset > 0) && (
            <Box flexShrink={0} height={1}>
              {isStreaming && <Text color="cyan">{spinnerChar}</Text>}
              {clampedOffset > 0 && (
                <Text color="yellow" bold>
                  {scrollBadge}
                </Text>
              )}
            </Box>
          )}
        </Box>
      )}
    </Box>
  );
}
