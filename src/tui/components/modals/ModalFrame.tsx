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
  return (
    <Box
      flexDirection="column"
      borderStyle="double"
      borderColor="cyan"
      paddingX={1}
      width={width}
      height={height}
    >
      <Box justifyContent="space-between">
        <Text bold color="cyan">
          {title}
        </Text>
        {subtitle && <Text dimColor>{subtitle}</Text>}
      </Box>

      <Box flexDirection="column" flexGrow={1} marginY={1}>
        {children}
      </Box>

      <Box>
        <Text dimColor>{footer}</Text>
      </Box>
    </Box>
  );
}
