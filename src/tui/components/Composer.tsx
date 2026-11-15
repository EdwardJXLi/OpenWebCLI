import React from 'react';
import { Box, Text } from 'ink';
import type { ChatAttachment } from '../../api/types.js';
import { TextInput } from './TextInput.js';

export interface ComposerProps {
  value: string;
  onChange: (value: string) => void;
  onSubmit: (value: string) => void;
  focused: boolean;
  isStreaming: boolean;
  attachments: ChatAttachment[];
  width: number;
}

export const SLASH_COMMANDS = [
  '/help',
  '/new',
  '/model',
  '/system',
  '/params',
  '/attach',
  '/knowledge',
  '/prompt',
  '/memories',
  '/tools',
  '/features',
  '/tags',
  '/folder',
  '/auth',
  '/logout',
  '/clear-attachments',
  '/export',
  '/quit',
];

export function getMatchingSlashCommands(value: string): string[] {
  if (!value.startsWith('/')) {
    return [];
  }
  const prefix = value.split(' ')[0] ?? '/';
  return SLASH_COMMANDS.filter((c) => c.startsWith(prefix)).slice(0, 6);
}

export function getComposerHeight(value: string, attachments: ChatAttachment[]): number {
  let height = 3; // top border + input line + bottom border
  if (attachments.length > 0) {
    height += 1;
  }
  if (getMatchingSlashCommands(value).length > 0) {
    height += 1;
  }
  return height;
}

export function Composer({
  value,
  onChange,
  onSubmit,
  focused,
  isStreaming,
  attachments,
  width,
}: ComposerProps): React.JSX.Element {
  const matchingCommands = getMatchingSlashCommands(value);
  const height = getComposerHeight(value, attachments);
  const innerWidth = Math.max(16, width - 4);

  return (
    <Box
      flexDirection="column"
      borderStyle="single"
      borderColor={isStreaming ? 'yellow' : focused ? 'cyan' : 'gray'}
      paddingX={1}
      width={width}
      height={height}
    >
      {attachments.length > 0 && (
        <Box width={innerWidth} height={1}>
          <Text wrap="truncate-end">
            <Text color="magenta" bold>
              Attached:{' '}
            </Text>
            {attachments.map((att) => (
              <Text
                key={`${att.type}:${att.id}`}
                color={att.type === 'collection' ? 'blue' : 'yellow'}
                bold
              >
                [{att.type === 'collection' ? 'KB' : 'File'}: {att.name ?? att.id}]{' '}
              </Text>
            ))}
          </Text>
        </Box>
      )}

      <Box width={innerWidth} height={1}>
        <Text bold color={isStreaming ? 'yellow' : focused ? 'cyan' : 'gray'}>
          {isStreaming ? '◌ ' : '❯ '}
        </Text>
        <Box width={Math.max(8, innerWidth - 2)} height={1}>
          <TextInput
            value={value}
            onChange={onChange}
            onSubmit={onSubmit}
            placeholder={
              isStreaming
                ? 'Generating... Esc to stop'
                : 'Message or /help (Ctrl+K palette, Ctrl+M models)'
            }
            focus={focused && !isStreaming}
            maxWidth={Math.max(8, innerWidth - 2)}
          />
        </Box>
      </Box>

      {matchingCommands.length > 0 && (
        <Box width={innerWidth} height={1}>
          <Text wrap="truncate-end">
            <Text color="yellow" bold>
              Commands:{' '}
            </Text>
            {matchingCommands.map((cmd) => (
              <Text key={cmd} color="cyan">
                {cmd}{' '}
              </Text>
            ))}
          </Text>
        </Box>
      )}
    </Box>
  );
}
