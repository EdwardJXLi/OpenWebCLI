import React from 'react';
import { Box, Text } from 'ink';
import type { ChatAttachment, ChatFeatures } from '../../api/types.js';

export interface StatusBarProps {
  serverUrl: string;
  profileName: string;
  userName?: string;
  modelId?: string;
  chatTitle: string;
  isStreaming: boolean;
  features: ChatFeatures;
  attachments: ChatAttachment[];
  selectedToolCount: number;
  width: number;
}

export function StatusBar({
  serverUrl,
  profileName,
  userName,
  modelId,
  chatTitle,
  isStreaming,
  features,
  attachments,
  selectedToolCount,
  width,
}: StatusBarProps): React.JSX.Element {
  const badges: string[] = [];
  if (features.web_search) badges.push('Web');
  if (features.code_interpreter) badges.push('Code');
  if (features.image_generation) badges.push('Img');
  if (features.memory) badges.push('Mem');
  if (selectedToolCount > 0) badges.push(`Tools:${selectedToolCount}`);
  if (attachments.length > 0) badges.push(`Files:${attachments.length}`);

  const titleMax = Math.max(12, Math.floor(width * 0.25));
  const clippedTitle =
    chatTitle.length > titleMax ? `${chatTitle.slice(0, titleMax - 1)}…` : chatTitle;

  return (
    <Box
      borderStyle="single"
      borderColor="cyan"
      paddingX={1}
      justifyContent="space-between"
      width={width}
    >
      <Box gap={1}>
        <Text bold color="cyan">
          owcli
        </Text>
        <Text dimColor>|</Text>
        <Text color="green">{modelId ?? '(no model)'}</Text>
        <Text dimColor>|</Text>
        <Text bold>{clippedTitle}</Text>
        {isStreaming && (
          <Text color="yellow" bold>
            {' '}
            [streaming - Esc to stop]
          </Text>
        )}
      </Box>
      <Box gap={1}>
        {badges.length > 0 && <Text color="magenta">[{badges.join(' ')}]</Text>}
        <Text dimColor>
          {userName ? `${userName}@` : ''}
          {profileName} ({serverUrl.replace(/^https?:\/\//, '')})
        </Text>
      </Box>
    </Box>
  );
}
