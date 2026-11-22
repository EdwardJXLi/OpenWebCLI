import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Box, Text, measureElement, useInput, usePaste, type DOMElement } from 'ink';
import {
  copySelectionToClipboard,
  setActiveTextSelection,
} from '../utils/clipboard.js';
import { isSgrMouseInput } from '../utils/mouse.js';
import { useMouse } from '../utils/useMouse.js';
import { displayWidth } from '../utils/markdown.js';
import {
  clampScrollTop,
  computeVisualLines,
  locateCursor,
  nextCodePointOffset,
  normalizeNewlines,
  offsetAtVisualPosition,
  prevCodePointOffset,
  type VisualLine,
} from '../utils/multiline.js';
import {
  isPointInInputRect,
  normalizeTextSelection,
  type InputRect,
  type TextSelectionRange,
} from './TextInput.js';

function selectionColumns(
  line: VisualLine,
  selection: { start: number; end: number } | null,
): { start: number; end: number } {
  if (!selection) {
    return { start: 0, end: 0 };
  }
  const relativeStart = Math.max(0, Math.min(line.text.length, selection.start - line.startOffset));
  const relativeEnd = Math.max(0, Math.min(line.text.length, selection.end - line.startOffset));
  if (relativeEnd <= relativeStart) {
    return { start: 0, end: 0 };
  }
  return {
    start: displayWidth(line.text.slice(0, relativeStart)),
    end: displayWidth(line.text.slice(0, relativeEnd)),
  };
}

function renderContent(
  text: string,
  selectionStart: number,
  selectionEnd: number,
  cursorCol: number | null,
): React.ReactNode[] {
  if (text.length === 0 && cursorCol === null) {
    return [' '];
  }
  const chars = Array.from(text);
  const columns = [0];
  for (const ch of chars) columns.push(columns.at(-1)! + displayWidth(ch));
  const cursorIndex = cursorCol === null ? -1 : columns.findIndex((col) => col === cursorCol);
  const total = cursorIndex === chars.length ? chars.length + 1 : chars.length;
  const nodes: React.ReactNode[] = [];
  let index = 0;
  while (index < total) {
    const isCursor = cursorIndex === index;
    const isSelected = columns[index]! >= selectionStart && columns[index]! < selectionEnd;
    let end = index + 1;
    if (!isCursor) {
      while (end < total) {
        const nextCursor = cursorIndex === end;
        const nextSelected = columns[end]! >= selectionStart && columns[end]! < selectionEnd;
        if (nextCursor || nextSelected !== isSelected) {
          break;
        }
        end++;
      }
    }
    const chunk = chars.slice(index, end).join('') || ' ';
    if (isCursor) {
      nodes.push(
        <Text key={`cursor-${index}`} inverse>
          {chunk}
        </Text>,
      );
    } else if (isSelected) {
      nodes.push(
        <Text key={`selection-${index}`} backgroundColor="blue" color="white">
          {chunk}
        </Text>,
      );
    } else {
      nodes.push(chunk);
    }
    index = end;
  }
  return nodes;
}

export interface MultilineTextInputProps {
  value: string;
  onChange: (value: string) => void;
  onSubmit?: (value: string) => void;
  placeholder?: string;
  focus?: boolean;
  mode?: 'editor' | 'chat';
  width: number;
  height: number;
  scrollRequest?: { seq: number; delta: number };
  clickRequest?: { seq: number; row: number; col: number };
  onStatusChange?: (status: {
    line: number;
    totalLines: number;
    canScrollUp: boolean;
    canScrollDown: boolean;
  }) => void;
}

export function MultilineTextInput({
  value,
  onChange,
  onSubmit,
  placeholder = '',
  focus = true,
  mode = 'editor',
  width,
  height,
  scrollRequest,
  clickRequest,
  onStatusChange,
}: MultilineTextInputProps): React.JSX.Element {
  const normalizedValue = normalizeNewlines(value);
  const [cursorOffset, setCursorOffset] = useState(normalizedValue.length);
  const [scrollTop, setScrollTop] = useState(0);
  const [selection, setSelection] = useState<TextSelectionRange | null>(null);
  const lastInternalValueRef = useRef(normalizedValue);
  const preferredColRef = useRef<number | null>(null);
  const lastScrollSeqRef = useRef(0);
  const lastClickSeqRef = useRef(0);
  const boxRef = useRef<DOMElement | null>(null);
  const instanceIdRef = useRef<symbol>(Symbol('MultilineTextInput'));
  const selectionRef = useRef<TextSelectionRange | null>(null);
  selectionRef.current = selection;
  const valueRef = useRef(normalizedValue);
  valueRef.current = normalizedValue;
  const dragRef = useRef<{
    anchor: number;
    focus: number;
    dragged: boolean;
    rect: InputRect;
  } | null>(null);

  const innerWidth = Math.max(8, width);
  const wrapWidth = Math.max(4, innerWidth - 1);
  const visibleRows = Math.max(1, height);

  const visualLines = useMemo(
    () => computeVisualLines(normalizedValue, wrapWidth),
    [normalizedValue, wrapWidth],
  );

  const clampedCursor = Math.max(0, Math.min(cursorOffset, normalizedValue.length));
  const cursorLoc = useMemo(
    () => locateCursor(visualLines, clampedCursor),
    [visualLines, clampedCursor],
  );

  useEffect(() => {
    if (normalizedValue !== lastInternalValueRef.current) {
      lastInternalValueRef.current = normalizedValue;
      preferredColRef.current = null;
      setCursorOffset(normalizedValue.length);
      setSelection(null);
      dragRef.current = null;
      return;
    }
    if (cursorOffset > normalizedValue.length) {
      setCursorOffset(normalizedValue.length);
    }
  }, [normalizedValue, cursorOffset]);

  useEffect(() => {
    if (!focus) {
      setSelection(null);
      dragRef.current = null;
    }
  }, [focus]);

  useEffect(() => {
    setScrollTop((prev) =>
      clampScrollTop(prev, cursorLoc.row, visibleRows, visualLines.length),
    );
  }, [cursorLoc.row, visibleRows, visualLines.length]);

  useEffect(() => {
    if (!scrollRequest || scrollRequest.seq === lastScrollSeqRef.current) {
      return;
    }
    lastScrollSeqRef.current = scrollRequest.seq;
    const maxScroll = Math.max(0, visualLines.length - visibleRows);
    setScrollTop((prev) =>
      Math.max(0, Math.min(maxScroll, prev + scrollRequest.delta)),
    );
  }, [scrollRequest, visualLines.length, visibleRows]);

  useEffect(() => {
    if (!clickRequest || clickRequest.seq === lastClickSeqRef.current) {
      return;
    }
    lastClickSeqRef.current = clickRequest.seq;
    preferredColRef.current = null;
    const targetRow = scrollTop + Math.max(0, Math.min(visibleRows - 1, clickRequest.row));
    const nextOffset = offsetAtVisualPosition(visualLines, targetRow, Math.max(0, clickRequest.col));
    setCursorOffset(nextOffset);
  }, [clickRequest, scrollTop, visibleRows, visualLines]);

  useEffect(() => {
    const id = instanceIdRef.current;
    if (!selection) {
      setActiveTextSelection(id, null);
      return;
    }
    const { start, end } = normalizeTextSelection(selection);
    if (start >= end) {
      setActiveTextSelection(id, null);
      return;
    }
    setActiveTextSelection(id, () => {
      const selected = valueRef.current.slice(start, end);
      if (!selected) {
        return false;
      }
      void copySelectionToClipboard(selected);
      setSelection(null);
      return true;
    });
  }, [selection, normalizedValue]);

  useEffect(() => {
    const id = instanceIdRef.current;
    return () => {
      setActiveTextSelection(id, null);
    };
  }, []);

  const effectiveScrollTop = Math.max(
    0,
    Math.min(scrollTop, Math.max(0, visualLines.length - visibleRows)),
  );
  const totalLogicalLines = useMemo(
    () => normalizedValue.split('\n').length,
    [normalizedValue],
  );

  useEffect(() => {
    onStatusChange?.({
      line: cursorLoc.logicalLine + 1,
      totalLines: totalLogicalLines,
      canScrollUp: effectiveScrollTop > 0,
      canScrollDown: effectiveScrollTop + visibleRows < visualLines.length,
    });
  }, [
    onStatusChange,
    cursorLoc.logicalLine,
    totalLogicalLines,
    effectiveScrollTop,
    visibleRows,
    visualLines.length,
  ]);

  const pointToOffset = (rect: InputRect, mouseX: number, mouseY: number): number => {
    const localRow = Math.max(0, Math.min(visibleRows - 1, mouseY - (rect.y + 1)));
    const localCol = Math.max(0, mouseX - (rect.x + 1));
    return offsetAtVisualPosition(visualLines, effectiveScrollTop + localRow, localCol);
  };

  useMouse((evt) => {
    if (mode === 'chat' && (evt.action === 'wheel_up' || evt.action === 'wheel_down') && boxRef.current) {
      const rect = measureElement(boxRef.current);
      if (isPointInInputRect(rect, evt.x, evt.y)) {
        const delta = evt.action === 'wheel_up' ? -2 : 2;
        setScrollTop((prev) => Math.max(0, Math.min(visualLines.length - visibleRows, prev + delta)));
      }
      return;
    }
    if (evt.action === 'press' && evt.button === 0) {
      if (!boxRef.current) {
        return;
      }
      const rect = measureElement(boxRef.current);
      if (!isPointInInputRect(rect, evt.x, evt.y)) {
        dragRef.current = null;
        if (selectionRef.current !== null) {
          setSelection(null);
        }
        return;
      }
      const offset = pointToOffset(rect, evt.x, evt.y);
      dragRef.current = { anchor: offset, focus: offset, dragged: false, rect };
      preferredColRef.current = null;
      setCursorOffset(offset);
      if (selectionRef.current !== null) {
        setSelection(null);
      }
      return;
    }

    if (evt.action === 'motion') {
      const drag = dragRef.current;
      if (!drag) {
        return;
      }
      const rect = boxRef.current ? measureElement(boxRef.current) : drag.rect;
      drag.rect = rect;
      const focus = pointToOffset(rect, evt.x, evt.y);
      if (focus !== drag.focus) {
        drag.focus = focus;
        if (focus !== drag.anchor) {
          drag.dragged = true;
        }
        preferredColRef.current = null;
        setCursorOffset(focus);
        if (drag.dragged) {
          setSelection(
            focus === drag.anchor ? null : { anchor: drag.anchor, focus },
          );
        }
      }
      return;
    }

    if (evt.action === 'release' && evt.button === 0) {
      const drag = dragRef.current;
      if (!drag) {
        return;
      }
      dragRef.current = null;
      const rect = boxRef.current ? measureElement(boxRef.current) : drag.rect;
      const focus = pointToOffset(rect, evt.x, evt.y);
      setCursorOffset(focus);
      setSelection(null);
      if (drag.dragged) {
        const { start, end } = normalizeTextSelection({ anchor: drag.anchor, focus });
        if (start < end) {
          const selected = valueRef.current.slice(start, end);
          if (selected.length > 0) {
            void copySelectionToClipboard(selected);
          }
        }
      }
    }
  });

  const emitChange = (next: string, nextCursor: number) => {
    lastInternalValueRef.current = next;
    preferredColRef.current = null;
    setSelection(null);
    onChange(next);
    setCursorOffset(nextCursor);
  };

  const replaceSelection = (text: string) => {
    const range = selectionRef.current ? normalizeTextSelection(selectionRef.current) : null;
    const start = range?.start ?? clampedCursor;
    const end = range?.end ?? clampedCursor;
    emitChange(normalizedValue.slice(0, start) + text + normalizedValue.slice(end), start + text.length);
  };

  const moveCursor = (nextOffset: number, extendSelection: boolean) => {
    if (extendSelection) {
      const anchor = selectionRef.current?.anchor ?? clampedCursor;
      setSelection(anchor === nextOffset ? null : { anchor, focus: nextOffset });
    } else {
      setSelection(null);
    }
    setCursorOffset(nextOffset);
  };

  usePaste((text) => {
    if (!focus) return;
    replaceSelection(normalizeNewlines(text).replace(/\t/g, '  '));
  }, { isActive: focus });

  useInput(
    (input, key) => {
      if (!focus || isSgrMouseInput(input) || key.eventType === 'release') {
        return;
      }

      if (key.escape || key.tab) {
        return;
      }

      if (mode === 'chat' && key.ctrl && (input === 'c' || input === 's' || input === 'k')) return;

      const lower = input.toLowerCase();
      const isCopyShortcut =
        (key.ctrl && input === 'c') ||
        (key.meta && lower === 'c') ||
        (key.super && lower === 'c') ||
        (key.ctrl && (input === 'C' || (key.shift && lower === 'c') || lower === 'y'));
      if (isCopyShortcut) {
        if (selectionRef.current !== null) {
          const { start, end } = normalizeTextSelection(selectionRef.current);
          if (start < end) {
            void copySelectionToClipboard(normalizedValue.slice(start, end));
          }
          setSelection(null);
        }
        return;
      }

      const submit = mode === 'chat'
        ? key.return && !key.shift && !key.meta
        : (key.ctrl && input === 's') || (key.return && (key.ctrl || key.meta));
      if (submit) {
        setSelection(null);
        onSubmit?.(normalizedValue);
        return;
      }

      if (key.upArrow) {
        if (cursorLoc.row === 0) return;
        const targetCol = preferredColRef.current ?? cursorLoc.col;
        preferredColRef.current = targetCol;
        const targetRow = Math.max(0, cursorLoc.row - 1);
        moveCursor(offsetAtVisualPosition(visualLines, targetRow, targetCol), key.shift);
        return;
      }

      if (key.downArrow) {
        if (cursorLoc.row === visualLines.length - 1) return;
        const targetCol = preferredColRef.current ?? cursorLoc.col;
        preferredColRef.current = targetCol;
        const targetRow = Math.min(visualLines.length - 1, cursorLoc.row + 1);
        moveCursor(offsetAtVisualPosition(visualLines, targetRow, targetCol), key.shift);
        return;
      }

      if (key.pageUp) {
        const targetCol = preferredColRef.current ?? cursorLoc.col;
        preferredColRef.current = targetCol;
        const targetRow = Math.max(0, cursorLoc.row - visibleRows);
        moveCursor(offsetAtVisualPosition(visualLines, targetRow, targetCol), key.shift);
        return;
      }

      if (key.pageDown) {
        const targetCol = preferredColRef.current ?? cursorLoc.col;
        preferredColRef.current = targetCol;
        const targetRow = Math.min(visualLines.length - 1, cursorLoc.row + visibleRows);
        moveCursor(offsetAtVisualPosition(visualLines, targetRow, targetCol), key.shift);
        return;
      }

      preferredColRef.current = null;

      if (key.return || (!key.ctrl && !key.meta && input === '\n') || (key.ctrl && input === 'j')) {
        replaceSelection('\n');
        return;
      }

      if (key.leftArrow) {
        const range = !key.shift && selectionRef.current ? normalizeTextSelection(selectionRef.current) : null;
        moveCursor(range?.start ?? prevCodePointOffset(normalizedValue, clampedCursor), key.shift);
        return;
      }

      if (key.rightArrow) {
        const range = !key.shift && selectionRef.current ? normalizeTextSelection(selectionRef.current) : null;
        moveCursor(range?.end ?? nextCodePointOffset(normalizedValue, clampedCursor), key.shift);
        return;
      }

      if (key.home || (key.ctrl && input === 'a')) {
        const currentLine = visualLines[cursorLoc.row];
        if (currentLine) {
          moveCursor(currentLine.startOffset, key.shift);
        }
        return;
      }

      if (key.end || (key.ctrl && input === 'e')) {
        moveCursor(
          offsetAtVisualPosition(visualLines, cursorLoc.row, Number.MAX_SAFE_INTEGER),
          key.shift,
        );
        return;
      }

      if (key.ctrl && input === 'u') {
        if (mode === 'chat') {
          emitChange('', 0);
          return;
        }
        const lastNewline = normalizedValue.lastIndexOf('\n', clampedCursor - 1);
        const lineStart = lastNewline + 1;
        if (clampedCursor > lineStart) {
          const next =
            normalizedValue.slice(0, lineStart) + normalizedValue.slice(clampedCursor);
          emitChange(next, lineStart);
        }
        return;
      }

      if (key.ctrl && input === 'k') {
        const nextNewline = normalizedValue.indexOf('\n', clampedCursor);
        const lineEnd = nextNewline === -1 ? normalizedValue.length : nextNewline;
        if (clampedCursor < lineEnd) {
          const next =
            normalizedValue.slice(0, clampedCursor) + normalizedValue.slice(lineEnd);
          emitChange(next, clampedCursor);
        }
        return;
      }

      if (key.ctrl && input === 'w') {
        if (selectionRef.current !== null) {
          replaceSelection('');
          return;
        }
        if (clampedCursor === 0) return;
        const before = normalizedValue.slice(0, clampedCursor);
        const after = normalizedValue.slice(clampedCursor);
        let trimmed: string;
        if (before.endsWith('\n')) {
          trimmed = before.slice(0, -1);
        } else {
          const lastNl = before.lastIndexOf('\n');
          const prefix = lastNl >= 0 ? before.slice(0, lastNl + 1) : '';
          const lineBefore = lastNl >= 0 ? before.slice(lastNl + 1) : before;
          trimmed = prefix + lineBefore.replace(/\S+\s*$/, '');
        }
        emitChange(trimmed + after, trimmed.length);
        return;
      }

      if (key.backspace) {
        if (selectionRef.current !== null) {
          replaceSelection('');
          return;
        }
        if (clampedCursor > 0) {
          const prevOffset = prevCodePointOffset(normalizedValue, clampedCursor);
          const next =
            normalizedValue.slice(0, prevOffset) + normalizedValue.slice(clampedCursor);
          emitChange(next, prevOffset);
        }
        return;
      }

      if (key.delete) {
        if (selectionRef.current !== null) {
          replaceSelection('');
          return;
        }
        if (clampedCursor < normalizedValue.length) {
          const nextOffset = nextCodePointOffset(normalizedValue, clampedCursor);
          const next =
            normalizedValue.slice(0, clampedCursor) + normalizedValue.slice(nextOffset);
          emitChange(next, clampedCursor);
        }
        return;
      }

      if (!key.ctrl && !key.meta && !key.super && input) {
        const sanitized = normalizeNewlines(input).replace(/\t/g, '  ');
        if (!sanitized) {
          return;
        }
        replaceSelection(sanitized);
      }
    },
    { isActive: focus },
  );

  if (normalizedValue.length === 0) {
    const shownPlaceholder =
      placeholder.length > wrapWidth
        ? `${placeholder.slice(0, Math.max(1, wrapWidth - 1))}…`
        : placeholder;
    const [firstChar = ' ', ...restChars] = Array.from(shownPlaceholder);
    const restPlaceholder = restChars.join('');
    return (
      <Box
        ref={boxRef}
        flexDirection="column"
        width={innerWidth}
        height={visibleRows}
        overflow="hidden"
      >
        <Box key={0} width={innerWidth} height={1} flexShrink={0}>
          {focus ? (
            <Text wrap="truncate-end">
              <Text inverse>{firstChar}</Text>
              {restPlaceholder && <Text dimColor>{restPlaceholder}</Text>}
            </Text>
          ) : (
            <Text dimColor wrap="truncate-end">
              {shownPlaceholder || ' '}
            </Text>
          )}
        </Box>
        {Array.from({ length: Math.max(0, visibleRows - 1) }, (_, idx) => (
          <Box key={idx + 1} width={innerWidth} height={1} flexShrink={0}>
            <Text> </Text>
          </Box>
        ))}
      </Box>
    );
  }

  const normalizedSelection = selection ? normalizeTextSelection(selection) : null;

  return (
    <Box
      ref={boxRef}
      flexDirection="column"
      width={innerWidth}
      height={visibleRows}
      overflow="hidden"
    >
      {Array.from({ length: visibleRows }, (_, idx) => {
        const rowIndex = effectiveScrollTop + idx;
        const line = visualLines[rowIndex];
        if (!line) {
          return (
            <Box key={idx} width={innerWidth} height={1} flexShrink={0}>
              <Text> </Text>
            </Box>
          );
        }

        const displayText = line.text.replace(/\t/g, ' ');
        const { start, end } = selectionColumns(line, normalizedSelection);
        if (!focus || rowIndex !== cursorLoc.row) {
          return (
            <Box key={idx} width={innerWidth} height={1} flexShrink={0}>
              <Text wrap="truncate-end">{renderContent(displayText, start, end, null)}</Text>
            </Box>
          );
        }

        return (
          <Box key={idx} width={innerWidth} height={1} flexShrink={0}>
            <Text wrap="truncate-end">
              {renderContent(displayText, start, end, cursorLoc.col)}
            </Text>
          </Box>
        );
      })}
    </Box>
  );
}
