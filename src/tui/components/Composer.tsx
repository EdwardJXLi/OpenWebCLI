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

const SLASH_COMMANDS = [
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

export function Composer({
  value,
  onChange,
  onSubmit,
  focused,
  isStreaming,
  attachments,
  width,
}: ComposerProps): React.JSX.Element {
  const matchingCommands = value.startsWith('/')
    ? SLASH_COMMANDS.filter((c) => c.startsWith(value.split(' ')[0] ?? '/')).slice(0, 6)
    : [];

  return (
    <Box
      flexDirection="column"
      borderStyle="single"
      borderColor={isStreaming ? 'yellow' : focused ? 'cyan' : 'gray'}
      paddingX={1}
      width={width}
    >
      {attachments.length > 0 && (
        <Box gap={1}>
          <Text color="magenta" bold>
            Attached:
          </Text>
          {attachments.map((att) => (
            <Text
              key={`${att.type}:${att.id}`}
              color={att.type === 'collection' ? 'blue' : 'yellow'}
              bold
            >
              [{att.type === 'collection' ? 'KB' : 'File'}: {att.name ?? att.id}]
            </Text>
          ))}
        </Box>
      )}

      <Box>
        <Text bold color={isStreaming ? 'yellow' : focused ? 'cyan' : 'gray'}>
          {isStreaming ? '◌ ' : '❯ '}
        </Text>
        <TextInput
          value={value}
          onChange={onChange}
          onSubmit={onSubmit}
          placeholder={
            isStreaming
              ? 'Generating... press Esc to stop'
              : 'Type a message or /help (Ctrl+K commands, Ctrl+M models, Tab focus)'
          }
          focus={focused && !isStreaming}
        />
      </Box>

      {matchingCommands.length > 0 && (
        <Box gap={2}>
          <Text color="yellow" bold>
            Commands:
          </Text>
          {matchingCommands.map((cmd) => (
            <Text key={cmd} color="cyan">
              {cmd}
            </Text>
          ))}
        </Box>
      )}
    </Box>
  );
}
