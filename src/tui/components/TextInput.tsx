import React, { useEffect, useRef, useState } from 'react';
import { Text, useInput } from 'ink';
import { isSgrMouseInput } from '../utils/mouse.js';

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
  const lastInternalValueRef = useRef(value);

  useEffect(() => {
    if (value !== lastInternalValueRef.current) {
      lastInternalValueRef.current = value;
      setCursorOffset(value.length);
      return;
    }
    if (cursorOffset > value.length) {
      setCursorOffset(value.length);
    }
  }, [value, cursorOffset]);

  useInput(
    (input, key) => {
      if (isSgrMouseInput(input) || key.eventType === 'release') {
        return;
      }

      if (key.upArrow || key.downArrow || key.tab || (key.ctrl && input === 'c')) {
        return;
      }

      if (key.return) {
        if (!key.ctrl && !key.meta) {
          onSubmit?.(value);
        }
        return;
      }

      if (key.leftArrow) {
        setCursorOffset((pos) => Math.max(0, pos - 1));
        return;
      }

      if (key.rightArrow) {
        setCursorOffset((pos) => Math.min(value.length, pos + 1));
        return;
      }

      if (key.home || (key.ctrl && input === 'a')) {
        setCursorOffset(0);
        return;
      }

      if (key.end || (key.ctrl && input === 'e')) {
        setCursorOffset(value.length);
        return;
      }

      if (key.ctrl && input === 'u') {
        lastInternalValueRef.current = '';
        onChange('');
        setCursorOffset(0);
        return;
      }

      if (key.ctrl && input === 'w') {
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
        if (cursorOffset > 0) {
          const next = value.slice(0, cursorOffset - 1) + value.slice(cursorOffset);
          lastInternalValueRef.current = next;
          onChange(next);
          setCursorOffset((pos) => Math.max(0, pos - 1));
        }
        return;
      }

      if (!key.ctrl && !key.meta && input) {
        const sanitized = input.replace(/[\r\n]+/g, ' ');
        if (!sanitized) {
          return;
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

  if (!displayed) {
    const shownPlaceholder =
      maxWidth && maxWidth > 2 && placeholder.length > maxWidth
        ? `${placeholder.slice(0, maxWidth - 1)}…`
        : placeholder;
    if (!focus) {
      return (
        <Text dimColor wrap="truncate-end">
          {shownPlaceholder}
        </Text>
      );
    }
    const [firstChar = ' ', ...restChars] = Array.from(shownPlaceholder);
    const restPlaceholder = restChars.join('');
    return (
      <Text wrap="truncate-end">
        <Text inverse>{firstChar}</Text>
        {restPlaceholder && <Text dimColor>{restPlaceholder}</Text>}
      </Text>
    );
  }

  if (!focus) {
    const shown =
      maxWidth && maxWidth > 2 && displayed.length > maxWidth
        ? `${displayed.slice(0, maxWidth - 1)}…`
        : displayed;
    return <Text wrap="truncate-end">{shown}</Text>;
  }

  let viewStart = 0;
  let viewEnd = displayed.length;
  if (maxWidth && maxWidth > 2 && displayed.length >= maxWidth) {
    const windowSize = maxWidth - 1;
    if (cursorOffset >= windowSize) {
      viewStart = cursorOffset - windowSize + 1;
    }
    viewEnd = Math.min(displayed.length, viewStart + windowSize);
  }

  const sliced = displayed.slice(viewStart, viewEnd);
  const localCursor = cursorOffset - viewStart;
  const beforeCursor = sliced.slice(0, localCursor);
  const cursorChar = sliced[localCursor] ?? ' ';
  const afterCursor = sliced.slice(localCursor + 1);

  return (
    <Text wrap="truncate-end">
      {beforeCursor}
      <Text inverse>{cursorChar}</Text>
      {afterCursor}
    </Text>
  );
}
