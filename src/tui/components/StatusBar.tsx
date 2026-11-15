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
  const badges: Array<{ label: string; color: string }> = [];
  if (features.web_search) badges.push({ label: 'Web', color: 'blue' });
  if (features.code_interpreter) badges.push({ label: 'Code', color: 'yellow' });
  if (features.image_generation) badges.push({ label: 'Img', color: 'magenta' });
  if (features.memory) badges.push({ label: 'Mem', color: 'green' });
  if (selectedToolCount > 0) badges.push({ label: `Tools:${selectedToolCount}`, color: 'cyan' });
  if (attachments.length > 0) badges.push({ label: `RAG:${attachments.length}`, color: 'magenta' });

  const titleMax = Math.max(12, Math.floor(width * 0.24));
  const clippedTitle =
    chatTitle.length > titleMax ? `${chatTitle.slice(0, titleMax - 1)}…` : chatTitle;

  return (
    <Box
      borderStyle="single"
      borderColor={isStreaming ? 'yellow' : 'cyan'}
      paddingX={1}
      justifyContent="space-between"
      width={width}
    >
      <Box gap={1}>
        <Text bold color="cyan">
          ◆ owcli
        </Text>
        <Text dimColor>│</Text>
        <Text bold color="green">
          {modelId ?? '(no model)'}
        </Text>
        <Text dimColor>│</Text>
        <Text color="white" bold>
          {clippedTitle}
        </Text>
        {isStreaming && (
          <Text color="yellow" bold>
            ● streaming (Esc stop)
          </Text>
        )}
      </Box>
      <Box gap={1}>
        {badges.map((b) => (
          <Text key={b.label} color={b.color} bold>
            [{b.label}]
          </Text>
        ))}
        <Text color="blue">
          {userName ? `${userName}@` : ''}
          {profileName}
        </Text>
        <Text dimColor>({serverUrl.replace(/^https?:\/\//, '')})</Text>
      </Box>
    </Box>
  );
}
