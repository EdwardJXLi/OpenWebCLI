import fs from 'node:fs/promises';
import path from 'node:path';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Box, Text, useApp, useInput } from 'ink';
import type { OpenWebUIClient } from '../api/client.js';
import {
  appendUserAndAssistant,
  createEditedUserBranch,
  createEmptyChat,
  createRegenerateBranch,
  getActiveBranch,
  normalizeChatObject,
  switchBranch,
  toCompletionMessages,
  updateMessageNode,
} from '../api/chatTree.js';
import type {
  ChatAttachment,
  ChatFeatures,
  ChatObject,
  ChatParams,
  ChatTitleIdResponse,
  FolderItem,
  OpenWebUIModel,
  SessionUser,
} from '../api/types.js';
import { updateActiveProfileFields } from '../config/store.js';
import type { ResolvedConnection } from '../config/types.js';
import { ChatView } from './components/ChatView.js';
import { Composer } from './components/Composer.js';
import { Sidebar, type SidebarFilter } from './components/Sidebar.js';
import { StatusBar } from './components/StatusBar.js';
import { copyToClipboard } from './utils/clipboard.js';
import { useTerminalSize } from './utils/useTerminalSize.js';

export type FocusPane = 'composer' | 'sidebar' | 'chat';

export interface AppProps {
  client: OpenWebUIClient;
  connection: ResolvedConnection;
  initialChatId?: string;
  initialModelId?: string;
}

export function App({
  client,
  connection,
  initialChatId,
  initialModelId,
}: AppProps): React.JSX.Element {
  const { exit } = useApp();
  const { columns, rows } = useTerminalSize();

  const [focus, setFocus] = useState<FocusPane>('composer');
  const [sidebarVisible, setSidebarVisible] = useState(columns >= 90);
  const [sidebarFilter, setSidebarFilter] = useState<SidebarFilter>('all');
  const [sidebarSearch, setSidebarSearch] = useState('');

  const [user, setUser] = useState<SessionUser | null>(null);
  const [models, setModels] = useState<OpenWebUIModel[]>([]);
  const [selectedModelId, setSelectedModelId] = useState<string | undefined>(
    initialModelId ?? connection.defaultModel,
  );
  const [systemPrompt, setSystemPrompt] = useState<string>(
    connection.defaultSystemPrompt ?? '',
  );
  const [chatParams, setChatParams] = useState<ChatParams>({});
  const [features, setFeatures] = useState<ChatFeatures>({});
  const [selectedToolIds, setSelectedToolIds] = useState<string[]>([]);
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);

  const [chats, setChats] = useState<ChatTitleIdResponse[]>([]);
  const [folders, setFolders] = useState<FolderItem[]>([]);
  const [activeChatId, setActiveChatId] = useState<string | undefined>(initialChatId);
  const [chatObj, setChatObj] = useState<ChatObject>(() =>
    createEmptyChat({ model: initialModelId ?? connection.defaultModel }),
  );

  const [composerValue, setComposerValue] = useState('');
  const [isStreaming, setIsStreaming] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);

  const flashNotice = useCallback((msg: string) => {
    setNotice(msg);
  }, []);

  const refreshSidebar = useCallback(async () => {
    try {
      const [list, folderList] = await Promise.all([
        sidebarSearch.trim()
          ? client.searchChats(sidebarSearch.trim())
          : sidebarFilter === 'pinned'
            ? client.listPinnedChats()
            : sidebarFilter === 'archived'
              ? client.listArchivedChats()
              : client.listChats(1),
        client.listFolders().catch(() => [] as FolderItem[]),
      ]);
      setChats(list);
      setFolders(folderList);
    } catch (err) {
      flashNotice(err instanceof Error ? err.message : 'Failed to load chats');
    }
  }, [client, sidebarFilter, sidebarSearch, flashNotice]);

  useEffect(() => {
    void (async () => {
      try {
        const [sessionUser, modelList, userSettings] = await Promise.all([
          client.getSessionUser(),
          client.listModels(),
          client.getUserSettings().catch(() => null),
        ]);
        setUser(sessionUser);
        setModels(modelList);

        if (!selectedModelId) {
          const settingsModel = userSettings?.ui?.models?.[0];
          const chosen = settingsModel ?? modelList[0]?.id;
          if (chosen) {
            setSelectedModelId(chosen);
          }
        }
        if (!systemPrompt && userSettings?.ui?.system) {
          setSystemPrompt(userSettings.ui.system);
        }

        if (initialChatId) {
          const loaded = await client.getChat(initialChatId);
          const normalized = normalizeChatObject(loaded.chat);
          setActiveChatId(loaded.id);
          setChatObj(normalized);
          if (normalized.models?.[0]) {
            setSelectedModelId(normalized.models[0]);
          }
        }
      } catch (err) {
        flashNotice(err instanceof Error ? err.message : 'Failed to connect to OpenWebUI');
      }
    })();
  }, [client, initialChatId]);

  useEffect(() => {
    void refreshSidebar();
  }, [refreshSidebar]);

  const loadChat = useCallback(
    async (chatId: string) => {
      try {
        const res = await client.getChat(chatId);
        const normalized = normalizeChatObject(res.chat);
        setActiveChatId(res.id);
        setChatObj(normalized);
        if (normalized.models?.[0]) {
          setSelectedModelId(normalized.models[0]);
        }
        if (normalized.system !== undefined) {
          setSystemPrompt(normalized.system);
        }
        setFocus('composer');
      } catch (err) {
        flashNotice(err instanceof Error ? err.message : 'Failed to load chat');
      }
    },
    [client, flashNotice],
  );

  const startNewChat = useCallback(() => {
    setActiveChatId(undefined);
    setChatObj(
      createEmptyChat({
        model: selectedModelId,
        system: systemPrompt || undefined,
        params: chatParams,
      }),
    );
    setAttachments([]);
    setFocus('composer');
    flashNotice('Started new chat');
  }, [selectedModelId, systemPrompt, chatParams, flashNotice]);

  const stopGeneration = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    if (activeChatId) {
      void client.stopChatTasks(activeChatId).catch(() => {});
    }
    setIsStreaming(false);
    flashNotice('Generation stopped');
  }, [activeChatId, client, flashNotice]);

  const runCompletionOnChat = useCallback(
    async (
      nextChat: ChatObject,
      existingChatId: string | undefined,
      assistantMessageId: string,
      modelId: string,
    ) => {
      setIsStreaming(true);
      const controller = new AbortController();
      abortRef.current = controller;

      let workingChat = nextChat;
      let persistedChatId = existingChatId;

      try {
        if (persistedChatId) {
          await client.updateChat(persistedChatId, workingChat);
        } else {
          const created = await client.createChat(workingChat);
          persistedChatId = created.id;
          setActiveChatId(created.id);
        }

        const branch = getActiveBranch(workingChat);
        const completionMessages = toCompletionMessages(
          branch,
          systemPrompt || workingChat.system,
        );

        let content = '';
        let reasoning = '';
        let usage: Record<string, number> | undefined;
        let sources: unknown[] | undefined;

        for await (const evt of client.streamChatCompletion(
          {
            model: modelId,
            messages: completionMessages,
            chat_id: persistedChatId,
            id: assistantMessageId,
            params: Object.keys(chatParams).length > 0 ? chatParams : undefined,
            features: Object.keys(features).length > 0 ? features : undefined,
            files: attachments.length > 0 ? attachments : undefined,
            tool_ids: selectedToolIds.length > 0 ? selectedToolIds : undefined,
            background_tasks: !existingChatId ? { title_generation: true } : undefined,
          },
          controller.signal,
        )) {
          if (evt.type === 'delta') {
            content += evt.content;
            workingChat = updateMessageNode(workingChat, assistantMessageId, { content });
            setChatObj(workingChat);
          } else if (evt.type === 'reasoning') {
            reasoning += evt.content;
            workingChat = updateMessageNode(workingChat, assistantMessageId, {
              reasoning_content: reasoning,
            });
            setChatObj(workingChat);
          } else if (evt.type === 'sources') {
            sources = evt.sources;
            workingChat = updateMessageNode(workingChat, assistantMessageId, {
              sources: evt.sources,
            });
            setChatObj(workingChat);
          } else if (evt.type === 'status') {
            const existingNode = workingChat.history.messages[assistantMessageId];
            const history = [...(existingNode?.statusHistory ?? []), evt.status];
            workingChat = updateMessageNode(workingChat, assistantMessageId, {
              statusHistory: history,
            });
            setChatObj(workingChat);
          } else if (evt.type === 'usage') {
            usage = evt.usage as Record<string, number>;
          } else if (evt.type === 'error') {
            workingChat = updateMessageNode(workingChat, assistantMessageId, {
              error: { content: evt.message },
              done: true,
            });
            setChatObj(workingChat);
            flashNotice(evt.message);
          }
        }

        workingChat = updateMessageNode(workingChat, assistantMessageId, {
          content,
          reasoning_content: reasoning || undefined,
          sources: sources as never,
          usage,
          done: true,
        });
        setChatObj(workingChat);

        if (persistedChatId) {
          await client.updateChat(persistedChatId, workingChat);
          void refreshSidebar();
        }
      } catch (err) {
        if ((err as Error).name !== 'AbortError') {
          const message = err instanceof Error ? err.message : 'Completion failed';
          workingChat = updateMessageNode(workingChat, assistantMessageId, {
            error: { content: message },
            done: true,
          });
          setChatObj(workingChat);
          flashNotice(message);
        }
      } finally {
        abortRef.current = null;
        setIsStreaming(false);
      }
    },
    [
      client,
      systemPrompt,
      chatParams,
      features,
      attachments,
      selectedToolIds,
      flashNotice,
      refreshSidebar,
    ],
  );

  const handleSendMessage = useCallback(
    async (rawText: string) => {
      const text = rawText.trim();
      if (!text) {
        return;
      }

      if (text.startsWith('/')) {
        const [cmdName, ...rest] = text.split(/\s+/);
        const arg = rest.join(' ').trim();
        setComposerValue('');

        switch (cmdName) {
          case '/quit':
          case '/exit':
            exit();
            return;
          case '/new':
            startNewChat();
            return;
          case '/help':
            flashNotice(
              'Commands: /new, /model <id>, /system <text>, /attach <path>, /clear-attachments, /export [file], /quit',
            );
            return;
          case '/model':
            if (arg) {
              setSelectedModelId(arg);
              void updateActiveProfileFields({ defaultModel: arg }).catch(() => {});
              flashNotice(`Model set to ${arg}`);
            } else {
              flashNotice(`Available models: ${models.map((m) => m.id).slice(0, 5).join(', ')}`);
            }
            return;
          case '/system':
            setSystemPrompt(arg);
            flashNotice(arg ? 'Updated system prompt' : 'Cleared system prompt');
            return;
          case '/attach':
            if (!arg) {
              flashNotice('Usage: /attach <file-path>');
              return;
            }
            try {
              flashNotice(`Uploading ${path.basename(arg)}...`);
              const uploaded = await client.uploadFile(arg);
              await client.waitForFileProcessed(uploaded.id);
              setAttachments((prev) => [
                ...prev,
                {
                  type: 'file',
                  id: uploaded.id,
                  name: uploaded.filename ?? path.basename(arg),
                },
              ]);
              flashNotice(`Attached ${uploaded.filename ?? arg}`);
            } catch (err) {
              flashNotice(err instanceof Error ? err.message : 'Upload failed');
            }
            return;
          case '/clear-attachments':
            setAttachments([]);
            flashNotice('Cleared attachments');
            return;
          case '/export': {
            const branch = getActiveBranch(chatObj);
            const md = [
              `# ${chatObj.title}\n`,
              ...branch.map((m) => `## ${m.role}\n\n${m.content}\n`),
            ].join('\n');
            const outPath = arg || `owcli-chat-${activeChatId ?? 'draft'}.md`;
            await fs.writeFile(outPath, md, 'utf8');
            flashNotice(`Exported to ${outPath}`);
            return;
          }
          default:
            flashNotice(`Unknown command "${cmdName}". Try /help.`);
            return;
        }
      }

      const modelId = selectedModelId ?? models[0]?.id;
      if (!modelId) {
        flashNotice('No model selected or available.');
        return;
      }

      setComposerValue('');
      const modelMeta = models.find((m) => m.id === modelId);
      const isFirstTurn = getActiveBranch(chatObj).length === 0;
      const baseChat = isFirstTurn
        ? { ...chatObj, title: text.slice(0, 60), system: systemPrompt || undefined }
        : chatObj;

      const appended = appendUserAndAssistant(baseChat, text, modelId, {
        modelName: modelMeta?.name ?? modelId,
        files: attachments.length > 0 ? attachments : undefined,
      });

      setChatObj(appended.chat);
      await runCompletionOnChat(
        appended.chat,
        activeChatId,
        appended.assistantMessageId,
        modelId,
      );
    },
    [
      exit,
      startNewChat,
      flashNotice,
      models,
      client,
      chatObj,
      activeChatId,
      selectedModelId,
      systemPrompt,
      attachments,
      runCompletionOnChat,
    ],
  );

  useInput((input, key) => {
    if (key.escape && isStreaming) {
      stopGeneration();
      return;
    }
    if (key.tab) {
      setFocus((prev) => {
        if (prev === 'composer') return sidebarVisible ? 'sidebar' : 'chat';
        if (prev === 'sidebar') return 'chat';
        return 'composer';
      });
      return;
    }
    if (key.ctrl && input === 'b') {
      setSidebarVisible((v) => {
        const next = !v;
        if (!next && focus === 'sidebar') {
          setFocus('composer');
        }
        return next;
      });
      return;
    }
    if (key.ctrl && input === 'n') {
      startNewChat();
    }
  });

  const activeBranch = useMemo(() => getActiveBranch(chatObj), [chatObj]);
  const statusHeight = 3;
  const noticeHeight = notice ? 1 : 0;
  const composerHeight = attachments.length > 0 || composerValue.startsWith('/') ? 5 : 4;
  const bodyHeight = Math.max(8, rows - statusHeight - composerHeight - noticeHeight);
  const sidebarWidth = sidebarVisible ? Math.min(34, Math.max(24, Math.floor(columns * 0.27))) : 0;
  const chatWidth = Math.max(30, columns - sidebarWidth);

  return (
    <Box flexDirection="column" width={columns} height={rows}>
      <StatusBar
        serverUrl={connection.url}
        profileName={connection.profileName}
        userName={user?.name}
        modelId={selectedModelId}
        chatTitle={chatObj.title}
        isStreaming={isStreaming}
        features={features}
        attachments={attachments}
        selectedToolCount={selectedToolIds.length}
        width={columns}
      />

      <Box flexDirection="row" height={bodyHeight} width={columns}>
        {sidebarVisible && (
          <Sidebar
            chats={chats}
            folders={folders}
            activeChatId={activeChatId}
            filter={sidebarFilter}
            searchQuery={sidebarSearch}
            focused={focus === 'sidebar'}
            width={sidebarWidth}
            height={bodyHeight}
            onChangeFilter={setSidebarFilter}
            onSearchChange={setSidebarSearch}
            onSelectChat={(id) => void loadChat(id)}
            onNewChat={startNewChat}
            onPinChat={(id) => void client.togglePinChat(id).then(() => refreshSidebar())}
            onArchiveChat={(id) => void client.toggleArchiveChat(id).then(() => refreshSidebar())}
            onForkChat={(id) =>
              void client.forkChat(id).then((forked) => {
                void refreshSidebar();
                void loadChat(forked.id);
              })
            }
            onDeleteChat={(id) =>
              void client.deleteChat(id).then(() => {
                if (id === activeChatId) {
                  startNewChat();
                }
                void refreshSidebar();
              })
            }
            onRenameChat={(id, newTitle) => {
              void (async () => {
                const current = await client.getChat(id);
                const updated = normalizeChatObject({ ...current.chat, title: newTitle });
                await client.updateChat(id, updated);
                if (id === activeChatId) {
                  setChatObj((prev) => ({ ...prev, title: newTitle }));
                }
                void refreshSidebar();
              })();
            }}
          />
        )}

        <ChatView
          chat={chatObj}
          messages={activeBranch}
          isStreaming={isStreaming}
          focused={focus === 'chat'}
          width={chatWidth}
          height={bodyHeight}
          onEditUserMessage={(msgId, newContent) => {
            const modelId = selectedModelId ?? models[0]?.id;
            if (!modelId) return;
            const edited = createEditedUserBranch(chatObj, msgId, newContent, modelId);
            setChatObj(edited.chat);
            void runCompletionOnChat(
              edited.chat,
              activeChatId,
              edited.assistantMessageId,
              modelId,
            );
          }}
          onRegenerateMessage={(assistantId) => {
            const modelId = selectedModelId ?? models[0]?.id;
            if (!modelId) return;
            const regen = createRegenerateBranch(chatObj, assistantId, modelId);
            setChatObj(regen.chat);
            void runCompletionOnChat(
              regen.chat,
              activeChatId,
              regen.assistantMessageId,
              modelId,
            );
          }}
          onSwitchBranch={(msgId, dir) => {
            const switched = switchBranch(chatObj, msgId, dir);
            setChatObj(switched);
            if (activeChatId) {
              void client.updateChat(activeChatId, switched).catch(() => {});
            }
          }}
          onCopyMessage={(content) => {
            void copyToClipboard(content).then((ok) => {
              flashNotice(ok ? 'Copied message to clipboard' : 'Clipboard copy unavailable');
            });
          }}
        />
      </Box>

      <Composer
        value={composerValue}
        onChange={setComposerValue}
        onSubmit={(val) => void handleSendMessage(val)}
        focused={focus === 'composer'}
        isStreaming={isStreaming}
        attachments={attachments}
        width={columns}
      />

      {notice && (
        <Box paddingX={1}>
          <Text color="yellow">{notice}</Text>
        </Box>
      )}
    </Box>
  );
}
