import React, { useEffect, useRef, useState } from 'react';
import { Box, Text, measureElement, useInput, type DOMElement } from 'ink';
import {
  copySelectionToClipboard,
  setActiveTextSelection,
} from '../utils/clipboard.js';
import { isSgrMouseInput } from '../utils/mouse.js';
import { useMouse } from '../utils/useMouse.js';
import { displayWidth } from '../utils/markdown.js';
import { nextCodePointOffset, prevCodePointOffset, textOffsetAtColumn } from '../utils/multiline.js';

export interface TextSelectionRange {
  anchor: number;
  focus: number;
}

export interface InputRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface InputViewWindow {
  viewStart: number;
  viewEnd: number;
}

export function normalizeTextSelection(sel: TextSelectionRange): {
  start: number;
  end: number;
} {
  return sel.anchor <= sel.focus
    ? { start: sel.anchor, end: sel.focus }
    : { start: sel.focus, end: sel.anchor };
}

export function computeInputViewWindow(
  text: string,
  cursorOffset: number,
  maxWidth?: number,
  focused = true,
  prevViewStart = 0,
): InputViewWindow {
  const textLength = text.length;
  if (textLength === 0) {
    return { viewStart: 0, viewEnd: 0 };
  }
  if (!focused) {
    const viewEnd = maxWidth && displayWidth(text) > maxWidth
      ? textOffsetAtColumn(text, Math.max(0, maxWidth - 1)) : textLength;
    return { viewStart: 0, viewEnd };
  }
  const clampedCursor = Math.max(0, Math.min(textLength, cursorOffset));
  const cursorWidth = displayWidth(text.slice(clampedCursor, nextCodePointOffset(text, clampedCursor))) || 1;
  if (!maxWidth || displayWidth(text) + (clampedCursor === textLength ? 1 : 0) <= maxWidth) {
    return { viewStart: 0, viewEnd: textLength };
  }

  let viewStart = textOffsetAtColumn(text, displayWidth(text.slice(0, Math.min(prevViewStart, clampedCursor))));
  if (displayWidth(text.slice(viewStart, clampedCursor)) + cursorWidth > maxWidth) {
    const startColumn = displayWidth(text.slice(0, clampedCursor)) + cursorWidth - maxWidth;
    viewStart = textOffsetAtColumn(text, startColumn);
    if (displayWidth(text.slice(0, viewStart)) < startColumn) {
      viewStart = nextCodePointOffset(text, viewStart);
    }
  }
  const viewEnd = viewStart + textOffsetAtColumn(text.slice(viewStart), maxWidth);
  return { viewStart, viewEnd };
}

export function isPointInInputRect(
  rect: InputRect,
  mouseX: number,
  mouseY: number,
): boolean {
  if (rect.width <= 0 || rect.height <= 0) {
    return false;
  }
  const localX = mouseX - (rect.x + 1);
  const localY = mouseY - (rect.y + 1);
  return localX >= 0 && localX < rect.width && localY >= 0 && localY < rect.height;
}

export function resolveMouseTextOffset(
  rect: InputRect,
  mouseX: number,
  viewStart: number,
  text: string,
): number {
  const localX = mouseX - (rect.x + 1);
  const clampedLocalX = Math.max(0, Math.min(rect.width, localX));
  return viewStart + textOffsetAtColumn(text.slice(viewStart), clampedLocalX);
}

export function resolveMouseTextSelection(
  rect: InputRect,
  anchorOffset: number,
  focusMouseX: number,
  viewStart: number,
  text: string,
): TextSelectionRange {
  const focus = resolveMouseTextOffset(rect, focusMouseX, viewStart, text);
  return { anchor: anchorOffset, focus };
}

export interface TextInputProps {
  value: string;
  onChange: (value: string) => void;
  onSubmit?: (value: string) => void;
  placeholder?: string;
  focus?: boolean;
  mask?: string;
  maxWidth?: number;
}

export function TextInput({
  value,
  onChange,
  onSubmit,
  placeholder = '',
  focus = true,
  mask,
  maxWidth,
}: TextInputProps): React.JSX.Element {
  const [cursorOffset, setCursorOffset] = useState(value.length);
  const [selection, setSelection] = useState<TextSelectionRange | null>(null);
  const [measuredWidth, setMeasuredWidth] = useState(0);

  const boxRef = useRef<DOMElement | null>(null);
  const instanceIdRef = useRef<symbol>(Symbol('TextInput'));
  const lastInternalValueRef = useRef(value);
  const prevFocusRef = useRef(focus);
  const valueRef = useRef(value);
  valueRef.current = value;
  const maskRef = useRef(mask);
  maskRef.current = mask;
  const selectionRef = useRef<TextSelectionRange | null>(null);
  selectionRef.current = selection;
  const viewStartRef = useRef(0);
  const dragRef = useRef<{
    anchor: number;
    focus: number;
    dragged: boolean;
    viewStart: number;
    rect: InputRect;
  } | null>(null);

  useEffect(() => {
    if (boxRef.current) {
      const rect = measureElement(boxRef.current);
      if (rect.width > 0 && rect.width !== measuredWidth) {
        setMeasuredWidth(rect.width);
      }
    }
  });

  useEffect(() => {
    if (prevFocusRef.current && !focus) {
      setSelection(null);
      dragRef.current = null;
    }
    prevFocusRef.current = focus;
  }, [focus]);

  useEffect(() => {
    if (value !== lastInternalValueRef.current) {
      lastInternalValueRef.current = value;
      setCursorOffset(value.length);
      setSelection(null);
      dragRef.current = null;
      return;
    }
    if (cursorOffset > value.length) {
      setCursorOffset(value.length);
    }
  }, [value, cursorOffset]);

  useEffect(() => {
    const id = instanceIdRef.current;
    if (mask || !selection) {
      setActiveTextSelection(id, null);
      return;
    }
    const { start, end } = normalizeTextSelection(selection);
    if (start >= end) {
      setActiveTextSelection(id, null);
      return;
    }
    setActiveTextSelection(id, () => {
      const current = valueRef.current;
      const selected = current.slice(start, end);
      if (!selected) {
        return false;
      }
      void copySelectionToClipboard(selected);
      setSelection(null);
      return true;
    });
  }, [selection, mask, value]);

  useEffect(() => {
    const id = instanceIdRef.current;
    return () => {
      setActiveTextSelection(id, null);
    };
  }, []);

  const mouseOffset = (rect: InputRect, mouseX: number, viewStart: number) => {
    const text = valueRef.current;
    const visible = maskRef.current ? maskRef.current.repeat(text.length) : text;
    const offset = resolveMouseTextOffset(rect, mouseX, viewStart, visible);
    return offset > 0 && (text.codePointAt(offset - 1) ?? 0) > 0xffff ? offset - 1 : offset;
  };

  useMouse((evt) => {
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
      const currentViewStart = viewStartRef.current;
      const offset = mouseOffset(rect, evt.x, currentViewStart);
      dragRef.current = {
        anchor: offset,
        focus: offset,
        dragged: false,
        viewStart: currentViewStart,
        rect,
      };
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
      const nextSel = { anchor: drag.anchor, focus: mouseOffset(rect, evt.x, drag.viewStart) };
      if (nextSel.focus !== drag.focus) {
        drag.focus = nextSel.focus;
        if (nextSel.focus !== drag.anchor) {
          drag.dragged = true;
        }
        setCursorOffset(nextSel.focus);
        if (drag.dragged) {
          setSelection(
            nextSel.focus === drag.anchor ? null : { anchor: drag.anchor, focus: nextSel.focus },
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
      const nextSel = { anchor: drag.anchor, focus: mouseOffset(rect, evt.x, drag.viewStart) };
      setCursorOffset(nextSel.focus);
      setSelection(null);
      if (drag.dragged && !maskRef.current) {
        const { start, end } = normalizeTextSelection(nextSel);
        if (start < end) {
          const selected = valueRef.current.slice(start, end);
          if (selected.length > 0) {
            void copySelectionToClipboard(selected);
          }
        }
      }
    }
  });

  useInput(
    (input, key) => {
      if (isSgrMouseInput(input) || key.eventType === 'release') {
        return;
      }

      if (key.upArrow || key.downArrow || key.tab || (key.ctrl && input === 'c')) {
        return;
      }

      if (key.escape) {
        if (selectionRef.current !== null) {
          setSelection(null);
        }
        return;
      }

      const lower = input.toLowerCase();
      const isCopyShortcut =
        (key.meta && lower === 'c') ||
        (key.super && lower === 'c') ||
        (key.ctrl && (input === 'C' || (key.shift && lower === 'c'))) ||
        (key.ctrl && lower === 'y');

      if (isCopyShortcut) {
        if (!mask && selectionRef.current !== null) {
          const { start, end } = normalizeTextSelection(selectionRef.current);
          if (start < end) {
            void copySelectionToClipboard(value.slice(start, end));
          }
        }
        return;
      }

      if (key.return) {
        if (!key.ctrl && !key.meta) {
          setSelection(null);
          onSubmit?.(value);
        }
        return;
      }

      if (key.leftArrow) {
        if (key.shift) {
          const anchor = selectionRef.current?.anchor ?? cursorOffset;
          const nextFocus = prevCodePointOffset(value, cursorOffset);
          setCursorOffset(nextFocus);
          setSelection(nextFocus === anchor ? null : { anchor, focus: nextFocus });
        } else if (selectionRef.current !== null) {
          const { start } = normalizeTextSelection(selectionRef.current);
          setSelection(null);
          setCursorOffset(start);
        } else {
          setCursorOffset((pos) => prevCodePointOffset(value, pos));
        }
        return;
      }

      if (key.rightArrow) {
        if (key.shift) {
          const anchor = selectionRef.current?.anchor ?? cursorOffset;
          const nextFocus = nextCodePointOffset(value, cursorOffset);
          setCursorOffset(nextFocus);
          setSelection(nextFocus === anchor ? null : { anchor, focus: nextFocus });
        } else if (selectionRef.current !== null) {
          const { end } = normalizeTextSelection(selectionRef.current);
          setSelection(null);
          setCursorOffset(end);
        } else {
          setCursorOffset((pos) => nextCodePointOffset(value, pos));
        }
        return;
      }

      if (key.home || (key.ctrl && input === 'a')) {
        if (key.home && key.shift) {
          const anchor = selectionRef.current?.anchor ?? cursorOffset;
          setCursorOffset(0);
          setSelection(anchor === 0 ? null : { anchor, focus: 0 });
        } else {
          setSelection(null);
          setCursorOffset(0);
        }
        return;
      }

      if (key.end || (key.ctrl && input === 'e')) {
        if (key.end && key.shift) {
          const anchor = selectionRef.current?.anchor ?? cursorOffset;
          setCursorOffset(value.length);
          setSelection(anchor === value.length ? null : { anchor, focus: value.length });
        } else {
          setSelection(null);
          setCursorOffset(value.length);
        }
        return;
      }

      if (key.ctrl && input === 'u') {
        setSelection(null);
        lastInternalValueRef.current = '';
        onChange('');
        setCursorOffset(0);
        return;
      }

      if (key.ctrl && input === 'w') {
        setSelection(null);
        const before = value.slice(0, cursorOffset);
        const after = value.slice(cursorOffset);
        const trimmed = before.replace(/\S+\s*$/, '');
        const next = trimmed + after;
        lastInternalValueRef.current = next;
        onChange(next);
        setCursorOffset(trimmed.length);
        return;
      }

      if (key.backspace || key.delete) {
        if (selectionRef.current !== null) {
          const { start, end } = normalizeTextSelection(selectionRef.current);
          if (start < end) {
            const next = value.slice(0, start) + value.slice(end);
            setSelection(null);
            lastInternalValueRef.current = next;
            onChange(next);
            setCursorOffset(start);
            return;
          }
          setSelection(null);
        }
        const start = key.backspace ? prevCodePointOffset(value, cursorOffset) : cursorOffset;
        const end = key.backspace ? cursorOffset : nextCodePointOffset(value, cursorOffset);
        if (end > start) {
          const next = value.slice(0, start) + value.slice(end);
          lastInternalValueRef.current = next;
          onChange(next);
          setCursorOffset(start);
        }
        return;
      }

      if (!key.ctrl && !key.meta && !key.super && input) {
        const sanitized = input.replace(/[\r\n]+/g, ' ');
        if (!sanitized) {
          return;
        }
        if (selectionRef.current !== null) {
          const { start, end } = normalizeTextSelection(selectionRef.current);
          if (start < end) {
            const next = value.slice(0, start) + sanitized + value.slice(end);
            setSelection(null);
            lastInternalValueRef.current = next;
            onChange(next);
            setCursorOffset(start + sanitized.length);
            return;
          }
          setSelection(null);
        }
        const next =
          value.slice(0, cursorOffset) + sanitized + value.slice(cursorOffset);
        lastInternalValueRef.current = next;
        onChange(next);
        setCursorOffset(cursorOffset + sanitized.length);
      }
    },
    { isActive: focus },
  );

  const displayed = (mask ? mask.repeat(value.length) : value).replace(/[\r\n]/g, ' ');
  const effectiveMaxWidth = maxWidth ?? (measuredWidth > 0 ? measuredWidth : undefined);

  if (!displayed) {
    viewStartRef.current = 0;
    const shownPlaceholder =
      effectiveMaxWidth && displayWidth(placeholder) > effectiveMaxWidth
        ? `${placeholder.slice(0, textOffsetAtColumn(placeholder, effectiveMaxWidth - 1))}…`
        : placeholder;
    if (!focus) {
      return (
        <Box ref={boxRef} flexGrow={1} height={1}>
          <Text dimColor wrap="truncate-end">
            {shownPlaceholder}
          </Text>
        </Box>
      );
    }
    const [firstChar = ' ', ...restChars] = Array.from(shownPlaceholder);
    const restPlaceholder = restChars.join('');
    return (
      <Box ref={boxRef} flexGrow={1} height={1}>
        <Text wrap="truncate-end">
          <Text inverse>{firstChar}</Text>
          {restPlaceholder && <Text dimColor>{restPlaceholder}</Text>}
        </Text>
      </Box>
    );
  }

  if (!focus && selection === null) {
    viewStartRef.current = 0;
    const shown =
      effectiveMaxWidth && displayWidth(displayed) > effectiveMaxWidth
        ? `${displayed.slice(0, textOffsetAtColumn(displayed, effectiveMaxWidth - 1))}…`
        : displayed;
    return (
      <Box ref={boxRef} flexGrow={1} height={1}>
        <Text wrap="truncate-end">{shown}</Text>
      </Box>
    );
  }

  const { viewStart, viewEnd } = computeInputViewWindow(
    displayed,
    cursorOffset,
    effectiveMaxWidth,
    focus || selection !== null,
    viewStartRef.current,
  );
  viewStartRef.current = viewStart;

  const sliced = displayed.slice(viewStart, viewEnd);
  const localCursor = cursorOffset - viewStart;
  const normSel = selection ? normalizeTextSelection(selection) : null;
  const localSelStart = normSel ? Math.max(0, normSel.start - viewStart) : 0;
  const localSelEnd = normSel ? Math.min(sliced.length, normSel.end - viewStart) : 0;
  const hasSel = normSel !== null && localSelEnd > localSelStart;

  const segments: React.ReactNode[] = [];
  let i = 0;
  while (i < sliced.length) {
    const isCur = focus && i === localCursor;
    const isSel = hasSel && i >= localSelStart && i < localSelEnd;
    let j = nextCodePointOffset(sliced, i);
    if (!isCur) {
      while (j < sliced.length) {
        const nextCur = focus && j === localCursor;
        const nextSel = hasSel && j >= localSelStart && j < localSelEnd;
        if (nextCur || nextSel !== isSel) {
          break;
        }
        j = nextCodePointOffset(sliced, j);
      }
    }
    const chunk = sliced.slice(i, j);
    if (isCur) {
      segments.push(
        <Text key={`cur-${i}`} inverse>
          {chunk}
        </Text>,
      );
    } else if (isSel) {
      segments.push(
        <Text key={`sel-${i}`} backgroundColor="blue" color="white">
          {chunk}
        </Text>,
      );
    } else {
      segments.push(chunk);
    }
    i = j;
  }

  const showTrailingCursor = focus && localCursor >= sliced.length;

  return (
    <Box ref={boxRef} flexGrow={1} height={1}>
      <Text wrap="truncate-end">
        {segments}
        {showTrailingCursor && <Text inverse> </Text>}
      </Text>
    </Box>
  );
}
