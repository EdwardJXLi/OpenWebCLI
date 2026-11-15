import React, { useEffect, useState } from 'react';
import { Text, useInput } from 'ink';
import { isSgrMouseInput } from '../utils/mouse.js';

export interface TextInputProps {
  value: string;
  onChange: (value: string) => void;
  onSubmit?: (value: string) => void;
  placeholder?: string;
  focus?: boolean;
  mask?: string;
}

export function TextInput({
  value,
  onChange,
  onSubmit,
  placeholder = '',
  focus = true,
  mask,
}: TextInputProps): React.JSX.Element {
  const [cursorOffset, setCursorOffset] = useState(value.length);

  useEffect(() => {
    if (cursorOffset > value.length) {
      setCursorOffset(value.length);
    }
  }, [value, cursorOffset]);

  useInput(
    (input, key) => {
      if (isSgrMouseInput(input)) {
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
        onChange('');
        setCursorOffset(0);
        return;
      }

      if (key.ctrl && input === 'w') {
        const before = value.slice(0, cursorOffset);
        const after = value.slice(cursorOffset);
        const trimmed = before.replace(/\S+\s*$/, '');
        onChange(trimmed + after);
        setCursorOffset(trimmed.length);
        return;
      }

      if (key.backspace || key.delete) {
        if (cursorOffset > 0) {
          const next = value.slice(0, cursorOffset - 1) + value.slice(cursorOffset);
          onChange(next);
          setCursorOffset((pos) => Math.max(0, pos - 1));
        }
        return;
      }

      if (!key.ctrl && !key.meta && input) {
        const sanitized = input.replace(/\r/g, '');
        if (!sanitized) {
          return;
        }
        const next =
          value.slice(0, cursorOffset) + sanitized + value.slice(cursorOffset);
        onChange(next);
        setCursorOffset(cursorOffset + sanitized.length);
      }
    },
    { isActive: focus },
  );

  const displayed = mask ? mask.repeat(value.length) : value;

  if (!displayed) {
    if (!focus) {
      return <Text dimColor>{placeholder}</Text>;
    }
    return (
      <Text>
        <Text inverse> </Text>
        <Text dimColor>{placeholder}</Text>
      </Text>
    );
  }

  if (!focus) {
    return <Text>{displayed}</Text>;
  }

  const beforeCursor = displayed.slice(0, cursorOffset);
  const cursorChar = displayed[cursorOffset] ?? ' ';
  const afterCursor = displayed.slice(cursorOffset + 1);

  return (
    <Text>
      {beforeCursor}
      <Text inverse>{cursorChar}</Text>
      {afterCursor}
    </Text>
  );
}
