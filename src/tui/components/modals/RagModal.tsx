import React, { useEffect, useRef, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import type { OpenWebUIClient } from '../../../api/client.js';
import type { ChatAttachment, FileItem, KnowledgeItem } from '../../../api/types.js';
import { useMouse } from '../../utils/useMouse.js';
import { TextInput } from '../TextInput.js';
import { ModalFrame } from './ModalFrame.js';

export interface RagModalProps {
  client: OpenWebUIClient;
  attachments: ChatAttachment[];
  initialTab?: 'upload' | 'files' | 'knowledge';
  width: number;
  height: number;
  originX?: number;
  originY?: number;
  onToggleAttachment: (attachment: ChatAttachment) => void;
  onClose: () => void;
}

export function RagModal({
  client,
  attachments,
  initialTab = 'knowledge',
  width,
  height,
  originX = 1,
  originY = 1,
  onToggleAttachment,
  onClose,
}: RagModalProps): React.JSX.Element {
  const [tab, setTab] = useState<'upload' | 'files' | 'knowledge'>(initialTab);
  const [files, setFiles] = useState<FileItem[]>([]);
  const [knowledge, setKnowledge] = useState<KnowledgeItem[]>([]);
  const [loadingFiles, setLoadingFiles] = useState(true);
  const [loadingKnowledge, setLoadingKnowledge] = useState(true);
  const [idx, setIdx] = useState(0);
  const [uploadPath, setUploadPath] = useState('');
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const mountedRef = useRef(false);

  const loadData = async () => {
    setLoadingFiles(true);
    setLoadingKnowledge(true);
    await Promise.all([
      client.listFiles().catch(() => [] as FileItem[]).then((items) => {
        if (!mountedRef.current) return;
        setFiles(items);
        setLoadingFiles(false);
      }),
      client.listKnowledge().catch(() => [] as KnowledgeItem[]).then((items) => {
        if (!mountedRef.current) return;
        setKnowledge(items);
        setLoadingKnowledge(false);
      }),
    ]);
  };

  useEffect(() => {
    mountedRef.current = true;
    void loadData();
    return () => { mountedRef.current = false; };
  }, []);

  const isAttached = (type: 'file' | 'collection', id: string) =>
    attachments.some((a) => a.type === type && a.id === id);

  const modalInner = Math.max(20, width - 4);
  const compactTabs = modalInner < 64;
  const kbTabLabel = `[1] Knowledge (${knowledge.length})`;
  const filesTabLabel = compactTabs
    ? `[2] Files (${files.length})`
    : `[2] Uploaded Files (${files.length})`;
  const uploadTabLabel = compactTabs ? '[3] Upload' : '[3] Upload File';

  const listLen = tab === 'files' ? files.length : tab === 'knowledge' ? knowledge.length : 0;
  const safeIdx = Math.min(idx, Math.max(0, listLen - 1));
  const maxRows = Math.max(2, height - 10 - (statusMsg ? 2 : 0));
  const start = Math.max(0, Math.min(safeIdx - Math.floor(maxRows / 2), listLen - maxRows));

  const toggleItemAt = (targetIdx: number) => {
    if (tab === 'files' && files[targetIdx]) {
      const f = files[targetIdx]!;
      onToggleAttachment({
        type: 'file',
        id: f.id,
        name: f.filename ?? f.meta?.name ?? f.id,
        file: { meta: f.meta },
      });
    } else if (tab === 'knowledge' && knowledge[targetIdx]) {
      const k = knowledge[targetIdx]!;
      onToggleAttachment({
        type: 'collection',
        id: k.id,
        name: k.name,
      });
    }
  };

  useInput((_input, key) => {
    if (key.escape) {
      onClose();
      return;
    }
    if (key.tab) {
      setIdx(0);
      setTab((prev) =>
        key.shift
          ? prev === 'knowledge'
            ? 'upload'
            : prev === 'upload'
              ? 'files'
              : 'knowledge'
          : prev === 'knowledge'
            ? 'files'
            : prev === 'files'
              ? 'upload'
              : 'knowledge',
      );
      return;
    }
    if (tab === 'files' || tab === 'knowledge') {
      if (key.upArrow) {
        setIdx((i) => Math.max(0, i - 1));
      } else if (key.downArrow) {
        setIdx((i) => Math.min(Math.max(0, listLen - 1), i + 1));
      } else if (key.return || _input === ' ') {
        toggleItemAt(safeIdx);
      }
    }
  });

  useMouse((evt) => {
    const inside =
      evt.x >= originX &&
      evt.x < originX + width &&
      evt.y >= originY &&
      evt.y < originY + height;
    if (!inside) {
      if (evt.action === 'press' && evt.button === 0) onClose();
      return;
    }
    if ((tab === 'files' || tab === 'knowledge') && evt.action === 'wheel_up') {
      setIdx((i) => Math.max(0, i - 1));
      return;
    }
    if ((tab === 'files' || tab === 'knowledge') && evt.action === 'wheel_down') {
      setIdx((i) => Math.min(Math.max(0, listLen - 1), i + 1));
      return;
    }
    if (evt.action === 'press' && evt.button === 0) {
      const contentY = evt.y - originY - 4;
      const localX = evt.x - originX - 2;
      if (contentY === 0) {
        const kbLen = kbTabLabel.length;
        const filesLen = filesTabLabel.length;
        if (localX <= kbLen) {
          setIdx(0);
          setTab('knowledge');
        } else if (localX <= kbLen + 2 + filesLen) {
          setIdx(0);
          setTab('files');
        } else {
          setIdx(0);
          setTab('upload');
        }
        return;
      }
      if (tab === 'files' || tab === 'knowledge') {
        const rowOffset = contentY - 2;
        if (rowOffset >= 0 && rowOffset < maxRows && start + rowOffset < listLen) {
          const target = start + rowOffset;
          setIdx(target);
          toggleItemAt(target);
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
      if (!mountedRef.current) return;
      onToggleAttachment({
        type: 'file',
        id: uploaded.id,
        name: uploaded.filename ?? trimmed,
        file: { meta: uploaded.meta },
      });
      setUploadPath('');
      setStatusMsg(`Attached ${uploaded.filename ?? uploaded.id}`);
      await loadData();
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Upload failed');
    }
  };

  return (
    <ModalFrame
      title="Files & Knowledge (RAG)"
      subtitle="Tab/S-Tab: tab"
      footer="Enter/Space/Click: attach  Tab: next tab  Esc: close"
      width={width}
      height={height}
    >
      <Box gap={2} marginBottom={1} width={modalInner} height={1} flexShrink={0}>
        <Text bold={tab === 'knowledge'} color={tab === 'knowledge' ? 'cyan' : 'gray'} wrap="truncate-end">
          {kbTabLabel}
        </Text>
        <Text bold={tab === 'files'} color={tab === 'files' ? 'cyan' : 'gray'} wrap="truncate-end">
          {filesTabLabel}
        </Text>
        <Text bold={tab === 'upload'} color={tab === 'upload' ? 'cyan' : 'gray'} wrap="truncate-end">
          {uploadTabLabel}
        </Text>
      </Box>

      {tab === 'knowledge' && (
        <Box flexDirection="column" width={modalInner}>
          {knowledge.length === 0 ? (
            <Box width={modalInner} height={1} flexShrink={0}>
              <Text dimColor wrap="truncate-end">{loadingKnowledge ? 'Loading knowledge bases...' : 'No knowledge bases available'}</Text>
            </Box>
          ) : (
            knowledge.slice(start, start + maxRows).map((k, i) => {
              const active = start + i === safeIdx;
              const checked = isAttached('collection', k.id);
              return (
                <Box key={k.id} width={modalInner} height={1} flexShrink={0}>
                  <Text
                    inverse={active}
                    color={checked ? 'green' : undefined}
                    wrap="truncate-end"
                  >
                    {checked ? '[x] ' : '[ ] '}
                    {k.name}
                    {k.description ? ` - ${k.description}` : ''}
                  </Text>
                </Box>
              );
            })
          )}
        </Box>
      )}

      {tab === 'files' && (
        <Box flexDirection="column" width={modalInner}>
          {files.length === 0 ? (
            <Box width={modalInner} height={1} flexShrink={0}>
              <Text dimColor wrap="truncate-end">{loadingFiles ? 'Loading files...' : 'No uploaded files'}</Text>
            </Box>
          ) : (
            files.slice(start, start + maxRows).map((f, i) => {
              const active = start + i === safeIdx;
              const checked = isAttached('file', f.id);
              return (
                <Box key={f.id} width={modalInner} height={1} flexShrink={0}>
                  <Text
                    inverse={active}
                    color={checked ? 'green' : undefined}
                    wrap="truncate-end"
                  >
                    {checked ? '[x] ' : '[ ] '}
                    {f.filename ?? f.meta?.name ?? f.id}
                  </Text>
                </Box>
              );
            })
          )}
        </Box>
      )}

      {tab === 'upload' && (
        <Box flexDirection="column" gap={1} width={modalInner}>
          <Text wrap="truncate-end">Enter local file path to upload, embed, and attach:</Text>
          <Box borderStyle="single" borderColor="cyan" paddingX={1} width={modalInner} height={3}>
            <TextInput
              value={uploadPath}
              onChange={setUploadPath}
              onSubmit={(val) => void handleUpload(val)}
              placeholder="/path/to/document.pdf"
              focus
              maxWidth={Math.max(10, modalInner - 4)}
            />
          </Box>
        </Box>
      )}

      {statusMsg && (
        <Box marginTop={1} width={modalInner} height={1} flexShrink={0}>
          <Text color="yellow" wrap="truncate-end">
            {statusMsg}
          </Text>
        </Box>
      )}
    </ModalFrame>
  );
}
