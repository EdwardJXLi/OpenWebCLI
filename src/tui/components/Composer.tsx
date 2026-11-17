import React from 'react';
import { Box, Text } from 'ink';
import type { ChatAttachment } from '../../api/types.js';
import {
  SLASH_COMMANDS,
  getMatchingSlashCommands,
  isTypingSlashCommand,
  resolveSlashTabCompletion,
  type SlashCompletionState,
} from '../utils/keyboard.js';
import { getPanelBorderProps } from '../utils/panelTheme.js';
import { TextInput } from './TextInput.js';

export {
  SLASH_COMMANDS,
  getMatchingSlashCommands,
  isTypingSlashCommand,
  resolveSlashTabCompletion,
  type SlashCompletionState,
};

export interface QueuedMessage {
  id: string;
  text: string;
  attachments: ChatAttachment[];
}

export interface ComposerProps {
  value: string;
  onChange: (value: string) => void;
  onSubmit: (value: string) => void;
  focused: boolean;
  isStreaming: boolean;
  isTemporary?: boolean;
  attachments: ChatAttachment[];
  queuedMessages?: QueuedMessage[];
  slashCompletion?: SlashCompletionState | null;
  width: number;
}

const MAX_VISIBLE_QUEUE_ROWS = 3;

export function getQueuedRowsCount(queuedCount: number): number {
  if (queuedCount <= 0) {
    return 0;
  }
  return Math.min(queuedCount, MAX_VISIBLE_QUEUE_ROWS);
}

export function getComposerHeight(
  value: string,
  attachments: ChatAttachment[],
  queuedCount = 0,
): number {
  let height = 3; // top border + input line + bottom border
  if (attachments.length > 0) {
    height += 1;
  }
  height += getQueuedRowsCount(queuedCount);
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
  isTemporary = false,
  attachments,
  queuedMessages = [],
  slashCompletion,
  width,
}: ComposerProps): React.JSX.Element {
  const completionActive = Boolean(
    slashCompletion &&
      slashCompletion.matches.length > 0 &&
      isTypingSlashCommand(value) &&
      slashCompletion.matches[slashCompletion.index] === value,
  );
  const allMatches = completionActive
    ? slashCompletion!.matches
    : getMatchingSlashCommands(value, 6);
  const activeIndex = completionActive ? slashCompletion!.index : -1;
  const maxVisible = 6;
  const visibleStart =
    activeIndex >= 0
      ? Math.max(0, Math.min(activeIndex - Math.floor(maxVisible / 2), allMatches.length - maxVisible))
      : 0;
  const matchingCommands = allMatches.slice(visibleStart, visibleStart + maxVisible);
  const activeCommand = activeIndex >= 0 ? allMatches[activeIndex] : undefined;
  const height = getComposerHeight(value, attachments, queuedMessages.length);
  const innerWidth = Math.max(16, width - 4);
  const overflowQueuedCount =
    queuedMessages.length > MAX_VISIBLE_QUEUE_ROWS
      ? queuedMessages.length - (MAX_VISIBLE_QUEUE_ROWS - 1)
      : 0;
  const visibleQueued =
    overflowQueuedCount > 0
      ? queuedMessages.slice(0, MAX_VISIBLE_QUEUE_ROWS - 1)
      : queuedMessages;

  const borderProps = getPanelBorderProps(focused, isTemporary);

  return (
    <Box
      flexDirection="column"
      {...borderProps}
      paddingX={1}
      width={width}
      height={height}
    >
      {visibleQueued.map((item, idx) => (
        <Box key={item.id} width={innerWidth} height={1} justifyContent="space-between">
          <Box
            flexShrink={1}
            width={idx === 0 ? Math.max(8, innerWidth - 13) : innerWidth}
            height={1}
          >
            <Text wrap="truncate-end">
              <Text color="cyan">↳ </Text>
              <Text dimColor>
                {queuedMessages.length > 1 ? `[${idx + 1}] ` : 'Queued: '}
              </Text>
              <Text>{item.text.replace(/[\r\n]+/g, ' ')}</Text>
            </Text>
          </Box>
          {idx === 0 && (
            <Box flexShrink={0} height={1}>
              <Text dimColor> Ctrl+X:clear</Text>
            </Box>
          )}
        </Box>
      ))}
      {overflowQueuedCount > 0 && (
        <Box width={innerWidth} height={1}>
          <Text wrap="truncate-end" dimColor>
            {`↳ … +${overflowQueuedCount} more queued`}
          </Text>
        </Box>
      )}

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
                [{att.type === 'collection' ? 'KB' : att.type === 'image' ? 'Image' : 'File'}: {att.name ?? att.id}]{' '}
              </Text>
            ))}
          </Text>
        </Box>
      )}

      <Box width={innerWidth} height={1}>
        <Text bold color={focused ? (isTemporary ? 'yellow' : 'cyan') : 'gray'}>
          {'❯ '}
        </Text>
        <Box width={Math.max(8, innerWidth - 2)} height={1}>
          <TextInput
            value={value}
            onChange={onChange}
            onSubmit={onSubmit}
            placeholder={
              isStreaming
                ? 'Queue next message... (Ctrl+C or Esc to cancel)'
                : queuedMessages.length > 0
                  ? 'Enter to resume queued messages, Ctrl+X to clear'
                : isTemporary
                  ? 'Temporary message... or /help'
                  : 'Message or /help for shortcuts'
            }
            focus={focused}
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
            {matchingCommands.map((cmd) =>
              cmd === activeCommand ? (
                <Text key={cmd} color="cyan" bold inverse>
                  {cmd}{' '}
                </Text>
              ) : (
                <Text key={cmd} color="cyan">
                  {cmd}{' '}
                </Text>
              ),
            )}
            <Text dimColor>(Tab: complete)</Text>
          </Text>
        </Box>
      )}
    </Box>
  );
}
