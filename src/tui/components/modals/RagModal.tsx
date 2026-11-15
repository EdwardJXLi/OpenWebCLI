import React, { useEffect, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import type { OpenWebUIClient } from '../../../api/client.js';
import type { ChatAttachment, FileItem, KnowledgeItem } from '../../../api/types.js';
import { TextInput } from '../TextInput.js';
import { ModalFrame } from './ModalFrame.js';

export interface RagModalProps {
  client: OpenWebUIClient;
  attachments: ChatAttachment[];
  initialTab?: 'upload' | 'files' | 'knowledge';
  width: number;
  height: number;
  onToggleAttachment: (attachment: ChatAttachment) => void;
  onClose: () => void;
}

export function RagModal({
  client,
  attachments,
  initialTab = 'knowledge',
  width,
  height,
  onToggleAttachment,
  onClose,
}: RagModalProps): React.JSX.Element {
  const [tab, setTab] = useState<'upload' | 'files' | 'knowledge'>(initialTab);
  const [files, setFiles] = useState<FileItem[]>([]);
  const [knowledge, setKnowledge] = useState<KnowledgeItem[]>([]);
  const [idx, setIdx] = useState(0);
  const [uploadPath, setUploadPath] = useState('');
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const loadData = async () => {
    try {
      const [fileList, kbList] = await Promise.all([
        client.listFiles().catch(() => [] as FileItem[]),
        client.listKnowledge().catch(() => [] as KnowledgeItem[]),
      ]);
      setFiles(fileList);
      setKnowledge(kbList);
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Failed to load RAG resources');
    }
  };

  useEffect(() => {
    void loadData();
  }, []);

  const isAttached = (type: 'file' | 'collection', id: string) =>
    attachments.some((a) => a.type === type && a.id === id);

  const listLen = tab === 'files' ? files.length : tab === 'knowledge' ? knowledge.length : 0;
  const safeIdx = Math.min(idx, Math.max(0, listLen - 1));

  useInput((_input, key) => {
    if (key.escape) {
      onClose();
      return;
    }
    if (key.tab) {
      setIdx(0);
      setTab((prev) =>
        prev === 'knowledge' ? 'files' : prev === 'files' ? 'upload' : 'knowledge',
      );
      return;
    }
    if (tab === 'files' || tab === 'knowledge') {
      if (key.upArrow) {
        setIdx((i) => Math.max(0, i - 1));
      } else if (key.downArrow) {
        setIdx((i) => Math.min(Math.max(0, listLen - 1), i + 1));
      } else if (key.return || _input === ' ') {
        if (tab === 'files' && files[safeIdx]) {
          const f = files[safeIdx]!;
          onToggleAttachment({
            type: 'file',
            id: f.id,
            name: f.filename ?? f.meta?.name ?? f.id,
          });
        } else if (tab === 'knowledge' && knowledge[safeIdx]) {
          const k = knowledge[safeIdx]!;
          onToggleAttachment({
            type: 'collection',
            id: k.id,
            name: k.name,
          });
        }
      }
    }
  });

  const handleUpload = async (filePath: string) => {
    const trimmed = filePath.trim();
    if (!trimmed) return;
    try {
      setStatusMsg('Uploading and indexing file...');
      const uploaded = await client.uploadFile(trimmed);
      await client.waitForFileProcessed(uploaded.id);
      onToggleAttachment({
        type: 'file',
        id: uploaded.id,
        name: uploaded.filename ?? trimmed,
      });
      setUploadPath('');
      setStatusMsg(`Attached ${uploaded.filename ?? uploaded.id}`);
      await loadData();
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Upload failed');
    }
  };

  const maxRows = Math.max(4, height - 9);
  const start = Math.max(0, Math.min(safeIdx - Math.floor(maxRows / 2), listLen - maxRows));

  return (
    <ModalFrame
      title="Files & Knowledge Bases (RAG)"
      subtitle="Tab: switch tab"
      footer="Enter/Space: attach or detach  Tab: next tab  Esc: close"
      width={width}
      height={height}
    >
      <Box gap={2} marginBottom={1}>
        <Text bold={tab === 'knowledge'} color={tab === 'knowledge' ? 'cyan' : 'gray'}>
          [1] Knowledge ({knowledge.length})
        </Text>
        <Text bold={tab === 'files'} color={tab === 'files' ? 'cyan' : 'gray'}>
          [2] Uploaded Files ({files.length})
        </Text>
        <Text bold={tab === 'upload'} color={tab === 'upload' ? 'cyan' : 'gray'}>
          [3] Upload Local File
        </Text>
      </Box>

      {tab === 'knowledge' && (
        <Box flexDirection="column">
          {knowledge.length === 0 ? (
            <Text dimColor>No knowledge bases available</Text>
          ) : (
            knowledge.slice(start, start + maxRows).map((k, i) => {
              const active = start + i === safeIdx;
              const checked = isAttached('collection', k.id);
              return (
                <Text key={k.id} inverse={active} color={checked ? 'green' : undefined}>
                  {checked ? '[x] ' : '[ ] '}
                  {k.name}
                  {k.description ? ` - ${k.description}` : ''}
                </Text>
              );
            })
          )}
        </Box>
      )}

      {tab === 'files' && (
        <Box flexDirection="column">
          {files.length === 0 ? (
            <Text dimColor>No uploaded files</Text>
          ) : (
            files.slice(start, start + maxRows).map((f, i) => {
              const active = start + i === safeIdx;
              const checked = isAttached('file', f.id);
              return (
                <Text key={f.id} inverse={active} color={checked ? 'green' : undefined}>
                  {checked ? '[x] ' : '[ ] '}
                  {f.filename ?? f.meta?.name ?? f.id}
                </Text>
              );
            })
          )}
        </Box>
      )}

      {tab === 'upload' && (
        <Box flexDirection="column" gap={1}>
          <Text>Enter local file path to upload, embed, and attach:</Text>
          <Box borderStyle="single" borderColor="cyan" paddingX={1}>
            <TextInput
              value={uploadPath}
              onChange={setUploadPath}
              onSubmit={(val) => void handleUpload(val)}
              placeholder="/path/to/document.pdf"
              focus
            />
          </Box>
        </Box>
      )}

      {statusMsg && (
        <Box marginTop={1}>
          <Text color="yellow">{statusMsg}</Text>
        </Box>
      )}
    </ModalFrame>
  );
}
