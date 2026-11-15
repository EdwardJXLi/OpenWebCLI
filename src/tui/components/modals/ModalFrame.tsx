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
  const innerWidth = Math.max(12, width - 4);
  const divider = '─'.repeat(innerWidth);
  const subtitleBudget = subtitle ? Math.min(subtitle.length, Math.floor(innerWidth * 0.45)) : 0;
  const titleBudget = Math.max(8, innerWidth - (subtitleBudget ? subtitleBudget + 2 : 0));

  return (
    <Box
      flexDirection="column"
      borderStyle="single"
      borderColor="cyan"
      paddingX={1}
      width={width}
      height={height}
    >
      <Box justifyContent="space-between" width={innerWidth} height={1} flexShrink={0}>
        <Box width={titleBudget} height={1} flexShrink={0}>
          <Text bold color="cyan" wrap="truncate-end">
            ◆ {title}
          </Text>
        </Box>
        {subtitle && (
          <Box width={subtitleBudget} justifyContent="flex-end" height={1} flexShrink={0}>
            <Text color="blue" wrap="truncate-end">
              {subtitle}
            </Text>
          </Box>
        )}
      </Box>

      <Box width={innerWidth} height={1} flexShrink={0}>
        <Text dimColor>{divider}</Text>
      </Box>

      <Box
        flexDirection="column"
        flexGrow={1}
        flexShrink={1}
        overflow="hidden"
        marginY={1}
        width={innerWidth}
      >
        {children}
      </Box>

      <Box flexDirection="column" width={innerWidth} height={2} flexShrink={0}>
        <Box width={innerWidth} height={1} flexShrink={0}>
          <Text dimColor>{divider}</Text>
        </Box>
        <Box width={innerWidth} height={1} flexShrink={0}>
          <Text color="cyan" dimColor wrap="truncate-end">
            {footer}
          </Text>
        </Box>
      </Box>
    </Box>
  );
}
