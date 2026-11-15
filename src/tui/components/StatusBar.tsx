import React from 'react';
import { Box, Text } from 'ink';
import type { ChatAttachment, ChatFeatures } from '../../api/types.js';

export interface StatusBarProps {
  serverUrl: string;
  profileName: string;
  userName?: string;
  modelId?: string;
  chatTitle: string;
  folderName?: string;
  isStreaming: boolean;
  features: ChatFeatures;
  attachments: ChatAttachment[];
  selectedToolCount: number;
  width: number;
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, Math.max(0, max - 1))}…` : text;
}

export function StatusBar({
  serverUrl,
  profileName,
  userName,
  modelId,
  chatTitle,
  folderName,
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

  const innerWidth = Math.max(20, width - 4);
  const rightBudget = Math.min(Math.floor(innerWidth * 0.42), 46);
  const leftBudget = Math.max(12, innerWidth - rightBudget - 2);
  const clippedFolder = folderName
    ? clip(folderName, Math.max(8, Math.floor(leftBudget * 0.25)))
    : undefined;
  const clippedTitle = clip(
    chatTitle,
    Math.max(8, Math.floor(leftBudget * (clippedFolder ? 0.3 : 0.4))),
  );

  const accountText = `${userName ? `${userName}@` : ''}${profileName} (${serverUrl.replace(/^https?:\/\//, '')})`;

  return (
    <Box
      borderStyle="single"
      borderColor={isStreaming ? 'yellow' : 'cyan'}
      paddingX={1}
      justifyContent="space-between"
      width={width}
      height={3}
    >
      <Box width={leftBudget} height={1}>
        <Text wrap="truncate-end">
          <Text bold color="cyan">
            ◆ owcli
          </Text>
          <Text dimColor> │ </Text>
          <Text bold color="green">
            {modelId ?? '(no model)'}
          </Text>
          <Text dimColor> │ </Text>
          {clippedFolder && (
            <>
              <Text color="blue" bold>
                {clippedFolder}
              </Text>
              <Text dimColor> / </Text>
            </>
          )}
          <Text color="white" bold>
            {clippedTitle}
          </Text>
          {isStreaming && (
            <Text color="yellow" bold>
              {' '}
              ● streaming
            </Text>
          )}
        </Text>
      </Box>
      <Box width={rightBudget} justifyContent="flex-end" height={1}>
        <Text wrap="truncate-end">
          {badges.map((b) => (
            <Text key={b.label} color={b.color} bold>
              [{b.label}]{' '}
            </Text>
          ))}
          <Text color="blue">{accountText}</Text>
        </Text>
      </Box>
    </Box>
  );
}
