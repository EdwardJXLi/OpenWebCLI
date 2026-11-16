import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import { isSgrMouseInput } from '../utils/mouse.js';
import {
  clampScrollTop,
  computeVisualLines,
  locateCursor,
  nextCodePointOffset,
  normalizeNewlines,
  offsetAtVisualPosition,
  prevCodePointOffset,
} from '../utils/multiline.js';

export interface MultilineTextInputProps {
  value: string;
  onChange: (value: string) => void;
  onSubmit?: (value: string) => void;
  placeholder?: string;
  focus?: boolean;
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
  width,
  height,
  scrollRequest,
  clickRequest,
  onStatusChange,
}: MultilineTextInputProps): React.JSX.Element {
  const normalizedValue = normalizeNewlines(value);
  const [cursorOffset, setCursorOffset] = useState(normalizedValue.length);
  const [scrollTop, setScrollTop] = useState(0);
  const lastInternalValueRef = useRef(normalizedValue);
  const preferredColRef = useRef<number | null>(null);
  const lastScrollSeqRef = useRef(0);
  const lastClickSeqRef = useRef(0);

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
      return;
    }
    if (cursorOffset > normalizedValue.length) {
      setCursorOffset(normalizedValue.length);
    }
  }, [normalizedValue, cursorOffset]);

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

  const emitChange = (next: string, nextCursor: number) => {
    lastInternalValueRef.current = next;
    onChange(next);
    setCursorOffset(nextCursor);
  };

  useInput(
    (input, key) => {
      if (isSgrMouseInput(input) || key.eventType === 'release') {
        return;
      }

      if (key.escape || key.tab || (key.ctrl && input === 'c')) {
        return;
      }

      if (
        (key.ctrl && input === 's') ||
        (key.return && (key.ctrl || key.meta))
      ) {
        onSubmit?.(normalizedValue);
        return;
      }

      if (key.upArrow) {
        const targetCol = preferredColRef.current ?? cursorLoc.col;
        preferredColRef.current = targetCol;
        const targetRow = Math.max(0, cursorLoc.row - 1);
        setCursorOffset(offsetAtVisualPosition(visualLines, targetRow, targetCol));
        return;
      }

      if (key.downArrow) {
        const targetCol = preferredColRef.current ?? cursorLoc.col;
        preferredColRef.current = targetCol;
        const targetRow = Math.min(visualLines.length - 1, cursorLoc.row + 1);
        setCursorOffset(offsetAtVisualPosition(visualLines, targetRow, targetCol));
        return;
      }

      if (key.pageUp) {
        const targetCol = preferredColRef.current ?? cursorLoc.col;
        preferredColRef.current = targetCol;
        const targetRow = Math.max(0, cursorLoc.row - visibleRows);
        setCursorOffset(offsetAtVisualPosition(visualLines, targetRow, targetCol));
        return;
      }

      if (key.pageDown) {
        const targetCol = preferredColRef.current ?? cursorLoc.col;
        preferredColRef.current = targetCol;
        const targetRow = Math.min(visualLines.length - 1, cursorLoc.row + visibleRows);
        setCursorOffset(offsetAtVisualPosition(visualLines, targetRow, targetCol));
        return;
      }

      preferredColRef.current = null;

      if (key.return || (!key.ctrl && !key.meta && input === '\n')) {
        const next =
          normalizedValue.slice(0, clampedCursor) +
          '\n' +
          normalizedValue.slice(clampedCursor);
        emitChange(next, clampedCursor + 1);
        return;
      }

      if (key.leftArrow) {
        setCursorOffset(prevCodePointOffset(normalizedValue, clampedCursor));
        return;
      }

      if (key.rightArrow) {
        setCursorOffset(nextCodePointOffset(normalizedValue, clampedCursor));
        return;
      }

      if (key.home || (key.ctrl && input === 'a')) {
        const currentLine = visualLines[cursorLoc.row];
        if (currentLine) {
          setCursorOffset(currentLine.startOffset);
        }
        return;
      }

      if (key.end || (key.ctrl && input === 'e')) {
        setCursorOffset(
          offsetAtVisualPosition(visualLines, cursorLoc.row, Number.MAX_SAFE_INTEGER),
        );
        return;
      }

      if (key.ctrl && input === 'u') {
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
        if (clampedCursor > 0) {
          const prevOffset = prevCodePointOffset(normalizedValue, clampedCursor);
          const next =
            normalizedValue.slice(0, prevOffset) + normalizedValue.slice(clampedCursor);
          emitChange(next, prevOffset);
        }
        return;
      }

      if (key.delete) {
        if (clampedCursor < normalizedValue.length) {
          const nextOffset = nextCodePointOffset(normalizedValue, clampedCursor);
          const next =
            normalizedValue.slice(0, clampedCursor) + normalizedValue.slice(nextOffset);
          emitChange(next, clampedCursor);
        }
        return;
      }

      if (!key.ctrl && !key.meta && input) {
        const sanitized = normalizeNewlines(input).replace(/\t/g, '  ');
        if (!sanitized) {
          return;
        }
        const next =
          normalizedValue.slice(0, clampedCursor) +
          sanitized +
          normalizedValue.slice(clampedCursor);
        emitChange(next, clampedCursor + sanitized.length);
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
      <Box flexDirection="column" width={innerWidth} height={visibleRows} overflow="hidden">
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

  return (
    <Box flexDirection="column" width={innerWidth} height={visibleRows} overflow="hidden">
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
        if (!focus || rowIndex !== cursorLoc.row) {
          return (
            <Box key={idx} width={innerWidth} height={1} flexShrink={0}>
              <Text wrap="truncate-end">{displayText || ' '}</Text>
            </Box>
          );
        }

        const cps = Array.from(displayText);
        const before = cps.slice(0, cursorLoc.col).join('');
        const cursorChar = cps[cursorLoc.col] ?? ' ';
        const after = cps.slice(cursorLoc.col + 1).join('');

        return (
          <Box key={idx} width={innerWidth} height={1} flexShrink={0}>
            <Text wrap="truncate-end">
              {before}
              <Text inverse>{cursorChar}</Text>
              {after}
            </Text>
          </Box>
        );
      })}
    </Box>
  );
}
