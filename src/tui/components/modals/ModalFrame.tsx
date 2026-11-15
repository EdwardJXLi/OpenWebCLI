import React from 'react';
import { Box, Text } from 'ink';

export interface ModalFrameProps {
  title: string;
  subtitle?: string;
  footer?: string;
  width: number;
  height?: number;
  children: React.ReactNode;
}

export function ModalFrame({
  title,
  subtitle,
  footer = 'Esc: close',
  width,
  height,
  children,
}: ModalFrameProps): React.JSX.Element {
  const divider = '─'.repeat(Math.max(12, width - 4));

  return (
    <Box
      flexDirection="column"
      borderStyle="single"
      borderColor="cyan"
      paddingX={1}
      width={width}
      height={height}
    >
      <Box justifyContent="space-between">
        <Text bold color="cyan">
          ◆ {title}
        </Text>
        {subtitle && <Text color="blue">{subtitle}</Text>}
      </Box>

      <Text dimColor>{divider}</Text>

      <Box flexDirection="column" flexGrow={1} marginY={1}>
        {children}
      </Box>

      <Box flexDirection="column">
        <Text dimColor>{divider}</Text>
        <Text color="cyan" dimColor>
          {footer}
        </Text>
      </Box>
    </Box>
  );
}
