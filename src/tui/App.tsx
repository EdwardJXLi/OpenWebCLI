import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Box, Text, useApp, useInput } from 'ink';
import { ApiError, type OpenWebUIClient } from '../api/client.js';
import {
  appendUserAndAssistant,
  createEditedUserBranch,
  createEmptyChat,
  createRegenerateBranch,
  getActiveBranch,
  getAttachmentKey,
  getChatContextAttachments,
  getMessageText,
  isImageAttachment,
  normalizeChatObject,
  switchBranch,
  toCompletionMessages,
  updateMessageNode,
} from '../api/chatTree.js';
import {
  buildCompletionFeatures,
  buildCompletionParams,
  buildPromptVariables,
  filterToolIds,
  isTemporaryChatAllowed,
  isTemporaryChatEnforced,
  resolveDefaultModelId,
  resolveModelDefaults,
} from '../api/modelDefaults.js';
import type {
  ChatAttachment,
  ChatFeatures,
  ChatObject,
  ChatParams,
  ChatMessageNode,
  ChatTitleIdResponse,
  FolderItem,
  OpenWebUIModel,
  ServerConfig,
  SessionUser,
  ToolItem,
  ToolInteractionRequest,
  ToolInteractionResponse,
  UserSettings,
} from '../api/types.js';
import { openExternalUrl } from '../cli/oidc.js';
import { loadConfig, removeProfile, updateActiveProfileFields } from '../config/store.js';
import type { ResolvedConnection } from '../config/types.js';
import { ChatView } from './components/ChatView.js';
import {
  Composer,
  getComposerHeight,
  getComposerLayout,
  isTypingSlashCommand,
  resolveSlashTabCompletion,
  type QueuedMessage,
  type ComposerProps,
  type SlashCompletionState,
} from './components/Composer.js';
import { Sidebar, type SidebarFilter } from './components/Sidebar.js';
import { StatusBar } from './components/StatusBar.js';
import { AuthProfilesModal } from './components/modals/AuthProfilesModal.js';
import { ChatMetaModal } from './components/modals/ChatMetaModal.js';
import {
  CommandPaletteModal,
  type PaletteCommand,
} from './components/modals/CommandPaletteModal.js';
import { FeaturesToolsModal } from './components/modals/FeaturesToolsModal.js';
import { McpSettingsModal } from './components/modals/McpSettingsModal.js';
import { MemoriesModal } from './components/modals/MemoriesModal.js';
import { ModelModal } from './components/modals/ModelModal.js';
import { PromptsModal } from './components/modals/PromptsModal.js';
import { RagModal } from './components/modals/RagModal.js';
import { ToolInteractionModal } from './components/modals/ToolInteractionModal.js';
import {
  clipboardEmitter,
  copyActiveTextSelection,
  copyToClipboard,
  readClipboardImage,
} from './utils/clipboard.js';
import { resolveCtrlCAction, type FocusPane } from './utils/keyboard.js';
import { isSgrMouseInput, mouseEmitter, type MouseEvent } from './utils/mouse.js';
import { normalizeNewlines } from './utils/multiline.js';
import { useTerminalSize } from './utils/useTerminalSize.js';

export type { FocusPane };

export type ActiveModal =
  | null
  | { kind: 'palette' }
  | { kind: 'model'; tab: 'models' | 'system' | 'params' }
  | { kind: 'rag'; tab: 'upload' | 'files' | 'knowledge' }
  | { kind: 'prompts' }
  | { kind: 'memories' }
  | { kind: 'features' }
  | { kind: 'mcp' }
  | { kind: 'meta'; targetChatId?: string; tab?: 'tags' | 'folder' }
  | { kind: 'auth' }
  | { kind: 'tool'; request: ToolInteractionRequest };

export interface AppProps {
  client: OpenWebUIClient;
  connection: ResolvedConnection;
  initialChatId?: string;
  initialModelId?: string;
  initialTemporary?: boolean;
  onSwitchAccount?: (errorMessage?: string) => void;
}

const DEFAULT_TOOLTIP =
  'Ctrl+B: chats  Ctrl+K: commands  Shift+Enter/Ctrl+J: newline  Ctrl+P: models  Alt+T: reasoning  Ctrl+O: open chat  Ctrl+T: temp  Ctrl+N: new';
const TEMP_TOOLTIP =
  'Ctrl+B: chats  Ctrl+K: commands  Shift+Enter/Ctrl+J: newline  Ctrl+T / /temp: exit temp  Alt+T: reasoning  Ctrl+P: models';
const TEMP_ENFORCED_TOOLTIP =
  'Temporary chat enforced  Ctrl+B: chats  Ctrl+K: commands  Shift+Enter/Ctrl+J: newline  Alt+T: reasoning  Ctrl+P: models';
const STREAMING_TOOLTIP =
  'Ctrl+C / Esc: cancel generation  Enter: queue message  Shift+Enter/Ctrl+J: newline  Alt+T: reasoning';
const NOTICE_TIMEOUT_MS = 4000;
// The Open WebUI search and archived chat routes return up to 60 chats per page.
const CHAT_HISTORY_PAGE_SIZE = 60;
const REASONING_EFFORTS = ['default', 'low', 'medium', 'high'];

const PALETTE_COMMANDS: PaletteCommand[] = [
  { id: 'new_chat', label: 'New Chat', shortcut: 'Ctrl+N' },
  { id: 'find_chats', label: 'Find chats' },
  { id: 'open_chat', label: 'Open Chat in Open WebUI', shortcut: 'Ctrl+O' },
  { id: 'toggle_temp', label: 'Toggle Temporary Chat', shortcut: 'Ctrl+T' },
  { id: 'models', label: 'Select Model', shortcut: 'Ctrl+P' },
  { id: 'system', label: 'Edit System Prompt', shortcut: '/system' },
  { id: 'params', label: 'Edit Model Parameters', shortcut: '/params' },
  { id: 'reasoning', label: 'Cycle Reasoning Effort', shortcut: 'Alt+T' },
  { id: 'rag', label: 'Attach Files & Knowledge Bases (RAG)', shortcut: '/knowledge' },
  { id: 'paste_image', label: 'Paste Image', shortcut: 'Ctrl+V' },
  { id: 'prompts', label: 'Insert Prompt Template', shortcut: '/prompt' },
  { id: 'memories', label: 'Manage Memories', shortcut: '/memories' },
  { id: 'features', label: 'Toggle Features & Server Tools', shortcut: '/tools' },
  { id: 'mcp', label: 'MCP Settings', shortcut: '/mcp' },
  { id: 'meta', label: 'Chat Tags & Folder', shortcut: '/tags' },
  { id: 'toggle_sidebar', label: 'Toggle Sidebar', shortcut: 'Ctrl+B' },
  { id: 'export', label: 'Export Active Chat to Markdown', shortcut: '/export' },
  { id: 'auth', label: 'Account, Profiles & OIDC Info', shortcut: '/auth' },
  { id: 'logout', label: 'Sign Out and Remove Active Profile', shortcut: '/logout' },
  { id: 'quit', label: 'Quit owcli', shortcut: '/quit' },
];

type ChatSettings = { system: string; params: ChatParams; models: string[] };
type PendingMessage = QueuedMessage & { clearedAttachmentKeys: ReadonlySet<string> };
type SidebarHistory = {
  key: string;
  chats: ChatTitleIdResponse[];
  nextPage?: number;
  loading: boolean;
};
type ChatDraft = {
  text: string;
  attachments: ChatAttachment[];
  clearedAttachmentKeys: ReadonlySet<string>;
};

const EMPTY_DRAFT: ChatDraft = { text: '', attachments: [], clearedAttachmentKeys: new Set() };

export function App({
  client,
  connection,
  initialChatId,
  initialModelId,
  initialTemporary,
  onSwitchAccount,
}: AppProps): React.JSX.Element {
  const { exit } = useApp();
  const { columns, rows } = useTerminalSize();

  const [focus, setFocus] = useState<FocusPane>('composer');
  const [modal, setModal] = useState<ActiveModal>(null);
  const [sidebarVisible, setSidebarVisible] = useState(columns >= 90);
  const [sidebarFilter, setSidebarFilter] = useState<SidebarFilter>('all');
  const [sidebarSearch, setSidebarSearch] = useState('');
  const [sidebarSearching, setSidebarSearching] = useState(false);
  const sidebarQuery = sidebarSearch.trim();
  const historyKey = sidebarQuery ? `search:${sidebarQuery}` : sidebarFilter === 'archived' ? 'archived' : undefined;

  const [isReady, setIsReady] = useState(false);
  const [initializationError, setInitializationError] = useState<string | null>(null);
  const [initializationAttempt, setInitializationAttempt] = useState(0);
  const [isLoadingChat, setIsLoadingChat] = useState(false);
  const [pendingChat, setPendingChat] = useState<{ id: string; title: string } | null>(null);
  const [user, setUser] = useState<SessionUser | null>(null);
  const [serverConfig, setServerConfig] = useState<ServerConfig | null>(null);
  const [userSettings, setUserSettings] = useState<UserSettings | null>(null);
  const [models, setModels] = useState<OpenWebUIModel[]>([]);
  const [tools, setTools] = useState<ToolItem[] | null>(null);
  const [selectedModelId, setSelectedModelId] = useState<string | undefined>(
    initialModelId ?? connection.defaultModel,
  );
  const [systemPrompt, setSystemPrompt] = useState<string>(
    connection.defaultSystemPrompt ?? '',
  );
  const [chatParams, setChatParams] = useState<ChatParams>({});
  const [features, setFeatures] = useState<ChatFeatures>({});
  const [selectedToolIds, setSelectedToolIds] = useState<string[]>([]);
  const [selectedFilterIds, setSelectedFilterIds] = useState<string[]>([]);
  const [selectedSkillIds, setSelectedSkillIds] = useState<string[]>([]);

  const [rootChats, setRootChats] = useState<ChatTitleIdResponse[]>([]);
  const [pinnedChats, setPinnedChats] = useState<ChatTitleIdResponse[]>([]);
  const [sidebarHistory, setSidebarHistory] = useState<SidebarHistory>();
  const visibleHistory = sidebarHistory?.key === historyKey ? sidebarHistory : undefined;
  const [folders, setFolders] = useState<FolderItem[]>([]);
  const [folderChats, setFolderChats] = useState<Record<string, ChatTitleIdResponse[]>>({});

  const [activeChatId, setActiveChatId] = useState<string | undefined>(undefined);
  const [activeFolderId, setActiveFolderId] = useState<string | null>(null);
  const [isTemporary, setIsTemporary] = useState<boolean>(
    Boolean(initialTemporary && !initialChatId),
  );
  const [chatObj, setChatObj] = useState<ChatObject>(() =>
    createEmptyChat({ model: initialModelId ?? connection.defaultModel }),
  );

  const [draft, setDraft] = useState(EMPTY_DRAFT);
  const { text: composerValue, attachments } = draft;
  const [slashCompletion, setSlashCompletion] = useState<SlashCompletionState | null>(null);
  const [queuedMessages, setQueuedMessages] = useState<QueuedMessage[]>([]);
  const [isStreaming, setIsStreaming] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [ctrlCPending, setCtrlCPending] = useState(false);
  const [chatScrollRequest, setChatScrollRequest] = useState<{ seq: number; delta: number }>({
    seq: 0,
    delta: 0,
  });
  const [sidebarMouseRequest, setSidebarMouseRequest] = useState<{
    seq: number;
    action: 'wheel_up' | 'wheel_down' | 'click';
    localY: number;
    localX: number;
  }>({ seq: 0, action: 'wheel_up', localY: 0, localX: 0 });

  const abortRef = useRef<AbortController | null>(null);
  const noticeTimerRef = useRef<NodeJS.Timeout | undefined>(undefined);
  const draftSeqRef = useRef(0);
  const chatSessionRef = useRef(0);
  const draftRef = useRef(draft);
  const draftChatIdRef = useRef<string | undefined>(undefined);
  const inactiveDraftsRef = useRef(new Map<string | undefined, ChatDraft>());
  const imagePasteInFlightRef = useRef(false);
  const imagePasteSeqRef = useRef(0);
  const deletingChatIdsRef = useRef(new Set<string>());
  const chatLoadingRef = useRef(false);
  const chatLoadControllerRef = useRef<AbortController | null>(null);
  const readyRef = useRef(false);
  const sidebarRequestRef = useRef(0);
  const historyRequestRef = useRef<number | undefined>(undefined);
  const refreshSidebarRef = useRef<() => Promise<void>>(async () => {});
  const renamedTitleRef = useRef<{ chatId: string; title: string } | null>(null);
  const settingsSaveRef = useRef<Promise<unknown>>(Promise.resolve());
  const pendingToolRef = useRef<((response: ToolInteractionResponse) => void) | null>(null);
  const streamingRef = useRef(false);
  const generationRunIdRef = useRef(0);
  const shouldDrainQueueRef = useRef(false);
  const queuedMessagesRef = useRef<PendingMessage[]>([]);
  const activeChatIdRef = useRef(activeChatId);
  activeChatIdRef.current = activeChatId;
  const temporaryChatIdRef = useRef<string | undefined>(undefined);
  const isTemporaryRef = useRef(isTemporary);
  isTemporaryRef.current = isTemporary;
  const chatObjRef = useRef(chatObj);
  chatObjRef.current = chatObj;
  const currentSettingsRef = useRef<ChatSettings>({ system: systemPrompt, params: chatParams, models: selectedModelId ? [selectedModelId] : [] });
  currentSettingsRef.current = { system: systemPrompt, params: chatParams, models: selectedModelId ? [selectedModelId] : [] };

  const loadImage = useCallback((url: string, signal: AbortSignal) => client.getImageDataUrl(url, signal), [client]);

  const enqueueMessage = useCallback((item: PendingMessage) => {
    const next = [...queuedMessagesRef.current, item];
    queuedMessagesRef.current = next;
    setQueuedMessages(next);
  }, []);

  const clearQueue = useCallback(() => {
    queuedMessagesRef.current = [];
    setQueuedMessages([]);
  }, []);

  const clearCtrlCPending = useCallback(() => {
    setCtrlCPending(false);
  }, []);

  const armCtrlCPending = useCallback(() => {
    setCtrlCPending(true);
  }, []);

  useEffect(() => {
    if (modal !== null || focus !== 'composer' || composerValue.length > 0) {
      clearCtrlCPending();
    }
  }, [modal, focus, composerValue, clearCtrlCPending]);

  const updateDraft = useCallback((update: (current: ChatDraft) => ChatDraft) => {
    const next = update(draftRef.current);
    draftRef.current = next;
    setDraft(next);
  }, []);

  const setComposerValue = useCallback((value: React.SetStateAction<string>) => {
    updateDraft(current => ({
      ...current,
      text: typeof value === 'function' ? value(current.text) : value,
    }));
  }, [updateDraft]);

  const setAttachments = useCallback((update: (current: ChatAttachment[]) => ChatAttachment[]) => {
    updateDraft(current => ({ ...current, attachments: update(current.attachments) }));
  }, [updateDraft]);

  const restoreChatDraft = useCallback((chatId?: string) => {
    const previousId = draftChatIdRef.current;
    if (previousId === chatId) return;
    const drafts = inactiveDraftsRef.current;
    const previous = draftRef.current;
    if (previous.text || previous.attachments.length || previous.clearedAttachmentKeys.size) {
      drafts.set(previousId, previous);
    }
    const next = drafts.get(chatId) ?? EMPTY_DRAFT;
    drafts.delete(chatId);
    draftChatIdRef.current = chatId;
    updateDraft(() => next);
    setSlashCompletion(null);
  }, [updateDraft]);

  const handleComposerChange = useCallback((next: string) => {
    setSlashCompletion(null);
    setComposerValue(next);
  }, [setComposerValue]);

  const flashNotice = useCallback((msg: string) => {
    setNotice(msg);
    clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = setTimeout(() => {
      noticeTimerRef.current = undefined;
      setNotice(null);
    }, NOTICE_TIMEOUT_MS);
  }, []);

  const clearDraftAttachments = useCallback(() => {
    imagePasteSeqRef.current += 1;
    setAttachments(() => []);
    flashNotice('Cleared attachments');
  }, [setAttachments, flashNotice]);

  useEffect(
    () => () => {
      clearTimeout(noticeTimerRef.current);
      noticeTimerRef.current = undefined;
    },
    [],
  );

  useEffect(() => {
    const onCopy = (ok: boolean) => {
      flashNotice(ok ? 'Copied selection to clipboard' : 'Clipboard copy unavailable');
    };
    clipboardEmitter.on('copy', onCopy);
    return () => {
      clipboardEmitter.removeListener('copy', onCopy);
    };
  }, [flashNotice]);

  const runAction = useCallback((action: () => Promise<unknown>) => {
    void action().catch((error: unknown) => {
      flashNotice(error instanceof Error ? error.message : 'Action failed');
    });
  }, [flashNotice]);

  const updateChatSettings = useCallback((patch: Partial<ChatSettings>) => {
    currentSettingsRef.current = { ...currentSettingsRef.current, ...patch };
    setChatObj((prev) => ({ ...prev, ...patch }));
    const chatId = activeChatIdRef.current;
    if (!chatId || isTemporaryRef.current) return;
    const save = settingsSaveRef.current.catch(() => {}).then(() => client.updateChat(chatId, patch));
    settingsSaveRef.current = save.catch(() => {});
    runAction(() => save);
  }, [client, runAction]);

  const changeReasoningEffort = useCallback((requested?: string) => {
    if (!readyRef.current || chatLoadingRef.current) {
      flashNotice('Wait for the chat to finish loading.');
      return;
    }
    const { reasoning_effort: current, ...rest } = currentSettingsRef.current.params;
    const index = REASONING_EFFORTS.indexOf(current ?? 'default');
    const effort = requested ?? REASONING_EFFORTS[(index + 1) % REASONING_EFFORTS.length]!;
    const params = effort === 'default' ? rest : { ...rest, reasoning_effort: effort };
    setChatParams(params);
    updateChatSettings({ params });
    flashNotice(`Reasoning effort: ${effort}`);
  }, [flashNotice, updateChatSettings]);

  const finishToolInteraction = useCallback((response: ToolInteractionResponse) => {
    pendingToolRef.current?.(response);
  }, []);

  const requestToolInteraction = useCallback((request: ToolInteractionRequest): Promise<ToolInteractionResponse> => {
    return new Promise((resolve) => {
      const finish = (response: ToolInteractionResponse) => {
        request.signal?.removeEventListener('abort', cancel);
        if (pendingToolRef.current === finish) {
          pendingToolRef.current = null;
          setModal((current) => current?.kind === 'tool' ? null : current);
        }
        resolve(response);
      };
      const cancel = () => finish({ action: 'reject' });
      pendingToolRef.current?.({ action: 'reject' });
      pendingToolRef.current = finish;
      request.signal?.addEventListener('abort', cancel, { once: true });
      if (request.signal?.aborted) cancel();
      else setModal({ kind: 'tool', request });
    });
  }, []);

  const refreshModels = useCallback(async () => {
    try {
      const modelList = await client.listModels();
      setModels(modelList);
      setSelectedModelId(
        (prev) =>
          prev ??
          resolveDefaultModelId({
            folder: activeFolderId
              ? folders.find((f) => f.id === activeFolderId)
              : undefined,
            userSettings,
            serverConfig,
            models: modelList,
            fallbackModelId: connection.defaultModel,
          }),
      );
    } catch (err) {
      flashNotice(err instanceof Error ? err.message : 'Failed to load models');
    }
  }, [
    client,
    flashNotice,
    activeFolderId,
    folders,
    userSettings,
    serverConfig,
    connection.defaultModel,
  ]);

  const refreshTools = useCallback(async () => {
    try {
      const toolList = await client.listTools();
      setTools(toolList);
      return toolList;
    } catch (err) {
      flashNotice(err instanceof Error ? err.message : 'Failed to load tools');
      setTools((prev) => prev ?? []);
      return [];
    }
  }, [client, flashNotice]);

  const connectMcpTool = useCallback(
    async (tool: ToolItem) => {
      const serverId = tool.id.split(':').at(-1) ?? '';
      if (!serverId || !tool.id.startsWith('server:mcp:')) {
        flashNotice('This tool server does not use browser authentication.');
        return;
      }
      const authUrl = `${connection.url}/oauth/clients/${encodeURIComponent(
        `mcp:${serverId}`,
      )}/authorize`;
      if (await openExternalUrl(authUrl)) {
        flashNotice('Complete sign-in in the browser, then press r to refresh tools.');
      } else {
        flashNotice(`Open this URL to authorize the MCP server: ${authUrl}`);
      }
    },
    [connection.url, flashNotice],
  );

  const loadHistoryPage = useCallback(async (page: number) => {
    if (!historyKey || (page > 1 && historyRequestRef.current === sidebarRequestRef.current)) return;
    const requestId = ++sidebarRequestRef.current;
    historyRequestRef.current = requestId;
    setSidebarHistory((current) => current?.key === historyKey
      ? { ...current, loading: true }
      : { key: historyKey, chats: [], loading: true });
    try {
      const chats = sidebarQuery
        ? await client.searchChats(sidebarQuery, page)
        : await client.listArchivedChats(page);
      if (sidebarRequestRef.current !== requestId) return;
      setSidebarHistory((current) => {
        const previous = page > 1 && current?.key === historyKey ? current.chats : [];
        return {
          key: historyKey,
          chats: [...new Map([...previous, ...chats].map((chat) => [chat.id, chat])).values()],
          nextPage: chats.length >= CHAT_HISTORY_PAGE_SIZE ? page + 1 : undefined,
          loading: false,
        };
      });
    } catch (err) {
      if (sidebarRequestRef.current !== requestId) return;
      setSidebarHistory((current) => current?.key === historyKey ? { ...current, loading: false } : current);
      flashNotice(err instanceof Error ? err.message : 'Failed to load chats');
    } finally {
      if (historyRequestRef.current === requestId) historyRequestRef.current = undefined;
    }
  }, [client, flashNotice, historyKey, sidebarQuery]);

  const refreshSidebar = useCallback(async () => {
    if (historyKey) return loadHistoryPage(1);
    const requestId = ++sidebarRequestRef.current;
    const isCurrent = () => sidebarRequestRef.current === requestId;
    try {
      if (sidebarFilter === 'pinned') {
        const pinned = await client.listPinnedChats();
        if (isCurrent()) setPinnedChats(pinned);
        return;
      }
      const [chatsRes, pinnedRes, folderList] = await Promise.all([
        client.listChats(undefined, { includeFolders: false, includePinned: false }),
        client.listPinnedChats(),
        client.listFolders(),
      ]);
      if (!isCurrent()) return;
      setRootChats(chatsRes);
      setPinnedChats(pinnedRes);
      setFolders((prev) => {
        const prevById = new Map(prev.map((f) => [f.id, f]));
        return folderList
          .map((f) => {
            const existing = prevById.get(f.id);
            return existing?.data && !f.data ? { ...f, data: existing.data } : f;
          })
          .sort((a, b) =>
            a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }),
          );
      });
      const expanded = folderList.filter((folder) => folder.is_expanded);
      const entries = await Promise.all(expanded.map(async (folder) =>
        [folder.id, await client.listAllFolderChats(folder.id)] as const,
      ));
      if (isCurrent()) {
        setFolderChats((prev) => ({
          ...Object.fromEntries(Object.entries(prev).filter(([id]) => folderList.some((f) => f.id === id))),
          ...Object.fromEntries(entries),
        }));
      }
    } catch (err) {
      if (isCurrent()) flashNotice(err instanceof Error ? err.message : 'Failed to load chats');
    }
  }, [client, sidebarFilter, historyKey, loadHistoryPage, flashNotice]);
  refreshSidebarRef.current = refreshSidebar;

  const applyDefaultsForModel = useCallback(
    (
      modelId: string | undefined,
      modelList: OpenWebUIModel[],
      cfg: ServerConfig | null,
      settings: UserSettings | null,
      sessionUser: SessionUser | null,
      toolList: ToolItem[] | null,
    ) => {
      const modelMeta = modelId ? modelList.find((m) => m.id === modelId) : undefined;
      const defaults = resolveModelDefaults({
        model: modelMeta,
        serverConfig: cfg,
        userSettings: settings,
        user: sessionUser,
        tools: toolList ?? undefined,
      });
      setFeatures(defaults.features);
      setSelectedToolIds(defaults.toolIds);
      setSelectedFilterIds(defaults.filterIds);
      setSelectedSkillIds(defaults.skillIds);
    },
    [],
  );

  useEffect(() => {
    const mountSeq = draftSeqRef.current;
    let cancelled = false;
    let connected = false;
    readyRef.current = false;
    setIsReady(false);
    setInitializationError(null);
    void (async () => {
      try {
        const [sessionUser, modelList, settings, cfg, toolList] = await Promise.all([
          client.getSessionUser(),
          client.listModels(),
          client.getUserSettings(),
          client.getConfig().catch(() => null),
          client.listTools().catch(() => null),
        ]);
        if (cancelled) return;
        connected = true;
        const tempDefault = isTemporaryChatAllowed(sessionUser) &&
          (isTemporaryChatEnforced(sessionUser) || Boolean(initialTemporary || settings?.ui?.temporaryChatByDefault));
        setIsTemporary(tempDefault);
        setUser(sessionUser);
        setModels(modelList);
        setUserSettings(settings);
        setServerConfig(cfg);
        setTools(toolList);

        let effectiveModelId = resolveDefaultModelId({
          explicitModelId: initialModelId,
          userSettings: settings,
          serverConfig: cfg,
          models: modelList,
          fallbackModelId: connection.defaultModel,
        });

        setSelectedModelId(effectiveModelId);
        if (!systemPrompt && settings?.ui?.system) {
          setSystemPrompt(settings.ui.system);
        }

        if (initialChatId) {
          const loaded = await client.getChat(initialChatId);
          if (cancelled) return;
          void client.markChatRead(loaded.id).catch(() => {});
          const normalized = normalizeChatObject(loaded.chat);
          const chatFolder =
            !normalized.models?.[0] && loaded.folder_id
              ? await client.getFolder(loaded.folder_id).catch(() => null)
              : null;
          if (cancelled) return;
          setIsTemporary(false);
          temporaryChatIdRef.current = undefined;
          draftChatIdRef.current = loaded.id;
          activeChatIdRef.current = loaded.id;
          setActiveChatId(loaded.id);
          setActiveFolderId(loaded.folder_id ?? null);
          setChatObj(normalized);
          if (normalized.models?.[0]) {
            effectiveModelId = normalized.models[0];
          } else {
            effectiveModelId = resolveDefaultModelId({
              explicitModelId: initialModelId,
              folder: chatFolder,
              userSettings: settings,
              serverConfig: cfg,
              models: modelList,
              fallbackModelId: connection.defaultModel,
            });
          }
          if (effectiveModelId) {
            setSelectedModelId(effectiveModelId);
          }
          setSystemPrompt(normalized.system ?? settings?.ui?.system ?? connection.defaultSystemPrompt ?? '');
          if (normalized.params) {
            setChatParams(normalized.params);
          }
        } else {
          const tempAllowed = isTemporaryChatAllowed(sessionUser);
          const tempEnforced = isTemporaryChatEnforced(sessionUser);
          const tempByDefault = Boolean(settings?.ui?.temporaryChatByDefault);
          if (!tempAllowed) {
            setIsTemporary(false);
            if (initialTemporary) {
              flashNotice('Temporary chats are disabled by server permissions.');
            }
          } else if (tempEnforced || initialTemporary || tempByDefault) {
            setIsTemporary(true);
          }
          if (draftSeqRef.current === mountSeq && effectiveModelId) {
            const resolvedModelId = effectiveModelId;
            setSelectedModelId(resolvedModelId);
            setChatObj((prev) =>
              getActiveBranch(prev).length === 0
                ? { ...prev, models: [resolvedModelId] }
                : prev,
            );
          }
        }
        applyDefaultsForModel(
          effectiveModelId,
          modelList,
          cfg,
          settings,
          sessionUser,
          toolList,
        );
      } catch (err) {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 401 && onSwitchAccount) {
          onSwitchAccount('Session expired or unauthorized. Please sign in again.');
          return;
        }
        if (connected) {
          flashNotice(err instanceof Error ? err.message : 'Failed to open the initial chat');
        } else {
          setInitializationError(err instanceof Error ? err.message : 'Failed to connect to OpenWebUI');
        }
      } finally {
        if (!cancelled) {
          readyRef.current = connected;
          setIsReady(connected);
          if (connected && initializationAttempt > 0) void refreshSidebarRef.current();
        }
      }
    })();
    return () => { cancelled = true; };
  }, [client, initialChatId, initializationAttempt]);

  useEffect(() => {
    sidebarRequestRef.current += 1;
    const timer = setTimeout(() => void refreshSidebar(), sidebarQuery ? 200 : 0);
    return () => {
      clearTimeout(timer);
      sidebarRequestRef.current += 1;
    };
  }, [refreshSidebar, sidebarQuery]);

  const abortActiveGeneration = useCallback(() => {
    generationRunIdRef.current += 1;
    shouldDrainQueueRef.current = false;
    const wasActive = streamingRef.current || abortRef.current !== null;
    streamingRef.current = false;
    abortRef.current?.abort();
    abortRef.current = null;
    const stopTargetId = activeChatIdRef.current ?? temporaryChatIdRef.current;
    if (wasActive && stopTargetId) {
      void client.stopChatTasks(stopTargetId).catch(() => {});
    }
    setIsStreaming(false);
    clearQueue();
  }, [client, clearQueue]);

  useEffect(() => () => {
    chatSessionRef.current += 1;
    draftSeqRef.current += 1;
    sidebarRequestRef.current += 1;
    generationRunIdRef.current += 1;
    chatLoadControllerRef.current?.abort();
    abortRef.current?.abort();
    const chatId = activeChatIdRef.current ?? temporaryChatIdRef.current;
    if (streamingRef.current && chatId) void client.stopChatTasks(chatId).catch(() => {});
  }, [client]);

  const canNavigate = useCallback(() => {
    if (!readyRef.current) {
      flashNotice('Wait for the connection to finish.');
      return false;
    }
    if (queuedMessagesRef.current.length > 0) {
      flashNotice('Send queued messages or press Ctrl+X to clear them before switching chats.');
      return false;
    }
    return true;
  }, [flashNotice]);

  const loadChat = useCallback(
    async (chatId: string) => {
      if (!canNavigate()) return;
      if (deletingChatIdsRef.current.has(chatId)) {
        flashNotice('Wait for this chat to finish deleting.');
        return;
      }
      abortActiveGeneration();
      chatLoadControllerRef.current?.abort();
      const controller = new AbortController();
      chatLoadControllerRef.current = controller;
      draftSeqRef.current += 1;
      const session = ++chatSessionRef.current;
      chatLoadingRef.current = true;
      setIsLoadingChat(true);
      const title = [...rootChats, ...pinnedChats, ...(visibleHistory?.chats ?? []), ...Object.values(folderChats).flat()]
        .find(chat => chat.id === chatId)?.title ?? 'Chat';
      setPendingChat({ id: chatId, title });
      restoreChatDraft(chatId);
      try {
        const res = await client.getChat(chatId, controller.signal);
        if (session !== chatSessionRef.current) return;
        void client.markChatRead(res.id).catch(() => {});
        const normalized = normalizeChatObject(res.chat);
        const folderIdFromSidebar = Object.entries(folderChats).find(([, items]) =>
          items.some((item) => item.id === chatId),
        )?.[0];
        const resolvedFolderId = res.folder_id ?? folderIdFromSidebar ?? null;
        let folderForChat = resolvedFolderId
          ? folders.find((f) => f.id === resolvedFolderId)
          : undefined;
        if (resolvedFolderId && !normalized.models?.[0] && !folderForChat?.data) {
          folderForChat = await client
            .getFolder(resolvedFolderId)
            .catch(() => folderForChat);
        }
        if (session !== chatSessionRef.current) return;
        renamedTitleRef.current = null;
        restoreChatDraft(res.id);
        inactiveDraftsRef.current.delete(undefined);
        activeChatIdRef.current = res.id;
        setActiveChatId(res.id);
        setActiveFolderId(resolvedFolderId);
        setIsTemporary(false);
        temporaryChatIdRef.current = undefined;
        setChatObj(normalized);
        const loadedModelId =
          normalized.models?.[0] ??
          resolveDefaultModelId({
            folder: folderForChat,
            userSettings,
            serverConfig,
            models,
            fallbackModelId: connection.defaultModel ?? selectedModelId,
          });
        if (loadedModelId) {
          setSelectedModelId(loadedModelId);
        }
        setSystemPrompt(
          normalized.system ?? userSettings?.ui?.system ?? connection.defaultSystemPrompt ?? '',
        );
        setChatParams(normalized.params ?? {});
        applyDefaultsForModel(
          loadedModelId,
          models,
          serverConfig,
          userSettings,
          user,
          tools,
        );
        setFocus('composer');
      } catch (err) {
        if (session === chatSessionRef.current) {
          restoreChatDraft(activeChatIdRef.current);
          flashNotice(err instanceof Error ? err.message : 'Failed to load chat');
        }
      } finally {
        if (session === chatSessionRef.current) {
          chatLoadingRef.current = false;
          setIsLoadingChat(false);
          setPendingChat(null);
          chatLoadControllerRef.current = null;
        }
      }
    },
    [
      client,
      flashNotice,
      folderChats,
      rootChats,
      pinnedChats,
      visibleHistory,
      folders,
      selectedModelId,
      connection.defaultModel,
      models,
      serverConfig,
      userSettings,
      user,
      tools,
      applyDefaultsForModel,
      abortActiveGeneration,
      canNavigate,
      restoreChatDraft,
    ],
  );

  const startNewChat = useCallback(
    (folderId?: string, explicitTemporary?: boolean) => {
      if (!canNavigate()) return;
      abortActiveGeneration();
      chatLoadControllerRef.current?.abort();
      chatLoadControllerRef.current = null;
      chatSessionRef.current += 1;
      renamedTitleRef.current = null;
      chatLoadingRef.current = false;
      setIsLoadingChat(false);
      setPendingChat(null);
      restoreChatDraft();
      updateDraft(() => EMPTY_DRAFT);
      setSlashCompletion(null);
      const reqSeq = ++draftSeqRef.current;
      const tempAllowed = isTemporaryChatAllowed(user);
      const tempEnforced = isTemporaryChatEnforced(user);
      const nextTemporary = !tempAllowed
        ? false
        : tempEnforced
          ? true
          : explicitTemporary !== undefined
            ? explicitTemporary
            : folderId
              ? false
              : Boolean(initialTemporary || userSettings?.ui?.temporaryChatByDefault);

      const effectiveFolderId = nextTemporary ? undefined : folderId;
      const targetFolder = effectiveFolderId
        ? folders.find((folder) => folder.id === effectiveFolderId)
        : undefined;
      const nextModelId = resolveDefaultModelId({
        explicitModelId: effectiveFolderId ? undefined : initialModelId,
        folder: targetFolder,
        userSettings,
        serverConfig,
        models,
        fallbackModelId: initialModelId ?? connection.defaultModel,
      });

      activeChatIdRef.current = undefined;
      setActiveChatId(undefined);
      setActiveFolderId(effectiveFolderId ?? null);
      setIsTemporary(nextTemporary);
      temporaryChatIdRef.current = undefined;
      if (nextModelId) {
        setSelectedModelId(nextModelId);
      }
      setChatObj(
        createEmptyChat({
          model: nextModelId,
          system: systemPrompt || undefined,
          params: chatParams,
        }),
      );
      applyDefaultsForModel(
        nextModelId,
        models,
        serverConfig,
        userSettings,
        user,
        tools,
      );
      setFocus('composer');
      const folderName = targetFolder?.name;
      flashNotice(
        nextTemporary
          ? 'Started temporary chat (not saved to server)'
          : folderName
            ? `Started new chat in ${folderName}`
            : 'Started new chat',
      );

      if (effectiveFolderId) {
        void client
          .getFolder(effectiveFolderId)
          .then((freshFolder) => {
            setFolders((prev) =>
              prev.map((f) => (f.id === effectiveFolderId ? { ...f, ...freshFolder } : f)),
            );
            if (draftSeqRef.current !== reqSeq) {
              return;
            }
            const freshModelId = resolveDefaultModelId({
              folder: freshFolder,
              userSettings,
              serverConfig,
              models,
              fallbackModelId: initialModelId ?? connection.defaultModel,
            });
            if (freshModelId && freshModelId !== nextModelId) {
              setSelectedModelId(freshModelId);
              setChatObj((prev) =>
                getActiveBranch(prev).length === 0
                  ? { ...prev, models: [freshModelId] }
                  : prev,
              );
              applyDefaultsForModel(
                freshModelId,
                models,
                serverConfig,
                userSettings,
                user,
                tools,
              );
            }
          })
          .catch(() => {});
      }
    },
    [
      client,
      initialModelId,
      initialTemporary,
      connection.defaultModel,
      systemPrompt,
      chatParams,
      models,
      serverConfig,
      userSettings,
      user,
      tools,
      folders,
      applyDefaultsForModel,
      flashNotice,
      abortActiveGeneration,
      canNavigate,
      restoreChatDraft,
      updateDraft,
    ],
  );

  const toggleTemporaryChat = useCallback(() => {
    if (!canNavigate() || chatLoadingRef.current) return;
    if (!isTemporaryChatAllowed(user)) {
      flashNotice('Temporary chats are disabled by server permissions.');
      return;
    }
    if (isTemporaryChatEnforced(user)) {
      setIsTemporary(true);
      flashNotice('Temporary chat is enforced by server policy.');
      return;
    }
    if (streamingRef.current) {
      flashNotice('Cancel or wait for the current response before switching temporary mode.');
      return;
    }
    const nextTemporary = !isTemporaryRef.current;
    if (!activeChatIdRef.current && getActiveBranch(chatObjRef.current).length === 0) {
      setIsTemporary(nextTemporary);
      if (nextTemporary) {
        setActiveFolderId(null);
      }
      temporaryChatIdRef.current = undefined;
      flashNotice(
        nextTemporary
          ? 'Temporary chat enabled (not saved to server)'
          : 'Temporary chat disabled',
      );
      return;
    }
    startNewChat(undefined, nextTemporary);
  }, [user, flashNotice, startNewChat, canNavigate]);

  const stopGeneration = useCallback(() => {
    generationRunIdRef.current += 1;
    shouldDrainQueueRef.current = false;
    streamingRef.current = false;
    abortRef.current?.abort();
    abortRef.current = null;
    const stopTargetId = activeChatIdRef.current ?? temporaryChatIdRef.current;
    if (stopTargetId) {
      void client.stopChatTasks(stopTargetId).catch(() => {});
    }
    setIsStreaming(false);
    setChatObj((prev) => {
      const currentId = prev.history.currentId;
      if (!currentId || prev.history.messages[currentId]?.done) {
        return prev;
      }
      return updateMessageNode(prev, currentId, { done: true });
    });
    const count = queuedMessagesRef.current.length;
    flashNotice(count > 0
      ? `Generation cancelled; ${count} queued. Enter to resume, Ctrl+X to clear.`
      : 'Generation cancelled');
  }, [client, flashNotice]);

  const exportActiveChat = useCallback(
    async (targetPath?: string) => {
      const branch = getActiveBranch(chatObj);
      const md = [
        `# ${chatObj.title}\n`,
        ...branch.map((m) => `## ${m.role}\n\n${getMessageText(m)}\n`),
      ].join('\n');
      const outPath = targetPath || `owcli-chat-${activeChatId ?? 'draft'}.md`;
      await fs.writeFile(outPath, md, 'utf8');
      flashNotice(`Exported to ${outPath}`);
    },
    [chatObj, activeChatId, flashNotice],
  );

  const openActiveChat = useCallback(async () => {
    if (!readyRef.current || chatLoadingRef.current) {
      flashNotice('Wait for the chat to finish loading.');
      return;
    }
    if (isTemporaryRef.current) {
      flashNotice('Temporary chats cannot be opened in Open WebUI.');
      return;
    }
    const chatId = activeChatIdRef.current;
    if (!chatId) {
      flashNotice('Send a message before opening this chat in Open WebUI.');
      return;
    }
    const url = `${client.baseUrl}/c/${encodeURIComponent(chatId)}`;
    const opened = await openExternalUrl(url);
    flashNotice(opened ? 'Opened chat in Open WebUI' : `Could not open browser. Open ${url}`);
  }, [client, flashNotice]);

  const handleLogout = useCallback(async () => {
    abortActiveGeneration();
    await client.signout().catch(() => {});
    const cfg = await loadConfig().catch(() => null);
    if (cfg?.profiles[connection.profileName]) {
      await removeProfile(connection.profileName).catch(() => {});
    }
    if (onSwitchAccount) {
      onSwitchAccount();
    } else {
      exit();
    }
  }, [abortActiveGeneration, client, connection.profileName, onSwitchAccount, exit]);

  const runCompletionOnChat = useCallback(
    async (
      nextChat: ChatObject,
      existingChatId: string | undefined,
      assistantMessageId: string,
      modelId: string,
      clearedAttachmentKeys = draftRef.current.clearedAttachmentKeys,
    ) => {
      const runId = ++generationRunIdRef.current;
      shouldDrainQueueRef.current = false;
      streamingRef.current = true;
      setIsStreaming(true);
      const controller = new AbortController();
      abortRef.current = controller;

      let workingChat = nextChat;
      let persistedChatId = existingChatId;
      const runTemporary = !persistedChatId && isTemporaryRef.current;
      let hadStreamError = false;

      const applyWorkingChat = (incoming: ChatObject) => {
        const renamed = renamedTitleRef.current;
        workingChat = { ...incoming, ...currentSettingsRef.current,
          ...(renamed && renamed.chatId === persistedChatId ? { title: renamed.title } : {}),
        };
        setChatObj(workingChat);
      };
      const updateWorkingMessage = (patch: Partial<ChatMessageNode>) => {
        applyWorkingChat(updateMessageNode(workingChat, assistantMessageId, patch));
      };

      try {
        await settingsSaveRef.current;
        if (generationRunIdRef.current !== runId) return;
        if (!persistedChatId && !runTemporary) {
          const created = await client.createChat(workingChat, {
            folder_id: activeFolderId,
          });
          if (generationRunIdRef.current !== runId) {
            return;
          }
          if (activeFolderId && created.folder_id !== activeFolderId) {
            await client.moveChatToFolder(created.id, activeFolderId).catch(() => {});
          }
          if (generationRunIdRef.current !== runId) return;
          persistedChatId = created.id;
          workingChat = { ...workingChat, id: created.id };
          draftChatIdRef.current = created.id;
          activeChatIdRef.current = created.id;
          setActiveChatId(created.id);
        }

        const assistantNode = workingChat.history.messages[assistantMessageId];
        const userNode = assistantNode?.parentId
          ? workingChat.history.messages[assistantNode.parentId]
          : undefined;

        const branch = getActiveBranch(workingChat);
        const files = getChatContextAttachments(workingChat, branch);
        for (const key of clearedAttachmentKeys) files.delete(key);
        for (const file of userNode?.files ?? []) files.set(getAttachmentKey(file), file);
        const effectiveAttachments = [...files.values()];
        const completionMessages = toCompletionMessages(
          branch,
          systemPrompt,
        );

        const modelMeta = models.find((m) => m.id === modelId);
        const terminalId =
          typeof modelMeta?.info?.meta?.terminalId === 'string' && modelMeta.info.meta.terminalId
            ? modelMeta.info.meta.terminalId
            : undefined;
        const effectiveParams = buildCompletionParams(chatParams, userSettings, modelMeta);
        const effectiveFeatures = buildCompletionFeatures(features, modelMeta, {
          serverConfig,
          user,
          terminalId,
        });
        const effectiveToolIds = filterToolIds(selectedToolIds, {
          serverConfig,
          tools: tools ?? undefined,
        });

        let content = '';
        let reasoning = '';
        let usage: Record<string, number> | undefined;
        let sources: unknown[] | undefined;

        const handleSseEvent = (evt: import('../api/types.js').StreamEvent) => {
          if (generationRunIdRef.current !== runId) {
            return;
          }
          if (evt.type === 'delta') {
            content += evt.content;
            updateWorkingMessage({ content });
          } else if (evt.type === 'reasoning') {
            reasoning += evt.content;
            updateWorkingMessage({
              reasoning_content: reasoning,
            });
          } else if (evt.type === 'sources') {
            sources = evt.sources;
            updateWorkingMessage({
              sources: evt.sources,
            });
          } else if (evt.type === 'status') {
            const existingNode = workingChat.history.messages[assistantMessageId];
            const history = [...(existingNode?.statusHistory ?? []), evt.status];
            updateWorkingMessage({
              statusHistory: history,
            });
          } else if (evt.type === 'usage') {
            usage = evt.usage as Record<string, number>;
          } else if (evt.type === 'error') {
            hadStreamError = true;
            updateWorkingMessage({
              error: { content: evt.message },
              done: true,
            });
            flashNotice(evt.message);
          }
        };

        if (runTemporary) {
          const result = await client.runTemporaryChatCompletion(
            {
              model: modelId,
              messages: completionMessages,
              id: assistantMessageId,
              user_message: userNode,
              model_item: modelMeta,
              params: effectiveParams,
              features: effectiveFeatures,
              files: effectiveAttachments.length > 0 ? effectiveAttachments : undefined,
              tool_ids: effectiveToolIds.length > 0 ? effectiveToolIds : undefined,
              filter_ids: selectedFilterIds.length > 0 ? selectedFilterIds : undefined,
              skill_ids: selectedSkillIds.length > 0 ? selectedSkillIds : undefined,
              terminal_id: terminalId,
              variables: buildPromptVariables(user),
            },
            {
              chatId: temporaryChatIdRef.current,
              onChatId: (tempId) => {
                if (generationRunIdRef.current === runId) {
                  temporaryChatIdRef.current = tempId;
                }
              },
              signal: controller.signal,
              onNodeUpdate: (nodePatch) => {
                if (generationRunIdRef.current !== runId) {
                  return;
                }
                updateWorkingMessage(nodePatch);
                if (nodePatch.error && typeof nodePatch.error === 'object') {
                  hadStreamError = true;
                  flashNotice(nodePatch.error.content);
                }
              },
              onStreamEvent: handleSseEvent,
              onToolCall: requestToolInteraction,
            },
          );

          if (generationRunIdRef.current !== runId) {
            return;
          }

          if (result.chatId) {
            temporaryChatIdRef.current = result.chatId;
          }

          if (result.mode === 'socket') {
            updateWorkingMessage({
              ...result.node,
              done: true,
            });
            if (result.node.error) {
              hadStreamError = true;
            }
          } else {
            updateWorkingMessage({
              content,
              reasoning_content: reasoning || undefined,
              sources: sources as never,
              usage,
              done: true,
            });
          }
        } else {
          const result = await client.runPersistedChatCompletion(
            {
              model: modelId,
              messages: completionMessages,
              chat_id: persistedChatId!,
              id: assistantMessageId,
              user_message: userNode,
              model_item: modelMeta,
              session_id: `owcli-${crypto.randomUUID()}`,
              params: effectiveParams,
              features: effectiveFeatures,
              files: effectiveAttachments.length > 0 ? effectiveAttachments : undefined,
              tool_ids: effectiveToolIds.length > 0 ? effectiveToolIds : undefined,
              filter_ids: selectedFilterIds.length > 0 ? selectedFilterIds : undefined,
              skill_ids: selectedSkillIds.length > 0 ? selectedSkillIds : undefined,
              terminal_id: terminalId,
              variables: buildPromptVariables(user),
              background_tasks: !existingChatId ? { title_generation: true } : undefined,
            },
            {
              signal: controller.signal,
              onChatUpdate: (updated) => {
                if (generationRunIdRef.current !== runId) {
                  return;
                }
                applyWorkingChat(normalizeChatObject(updated.chat));
              },
              onStreamEvent: handleSseEvent,
              onToolCall: requestToolInteraction,
            },
          );

          if (generationRunIdRef.current !== runId) {
            return;
          }

          if (result.mode === 'persisted') {
            const normalized = normalizeChatObject(result.chat.chat);
            if (normalized.history.messages[assistantMessageId]?.error) {
              hadStreamError = true;
            }
            applyWorkingChat(normalized);
            void refreshSidebarRef.current();
          } else {
            updateWorkingMessage({
              content,
              reasoning_content: reasoning || undefined,
              sources: sources as never,
              usage,
              done: true,
            });
            if (persistedChatId) {
              await settingsSaveRef.current;
              if (generationRunIdRef.current !== runId) return;
              applyWorkingChat(workingChat);
              await client.updateChat(persistedChatId, workingChat);
              void refreshSidebarRef.current();
            }
          }
        }

        if (!hadStreamError && !controller.signal.aborted && generationRunIdRef.current === runId) {
          shouldDrainQueueRef.current = true;
        } else if (hadStreamError && generationRunIdRef.current === runId) {
          shouldDrainQueueRef.current = false;
        }
      } catch (err) {
        if (generationRunIdRef.current !== runId) {
          return;
        }
        if ((err as Error).name !== 'AbortError') {
          controller.abort();
          const stopId = persistedChatId ?? temporaryChatIdRef.current;
          if (stopId) void client.stopChatTasks(stopId).catch(() => {});
          shouldDrainQueueRef.current = false;
          const message =
            err instanceof ApiError
              ? `${err.status}: ${err.detail}`
              : err instanceof Error
                ? err.message
                : 'Completion failed';
          updateWorkingMessage({
            error: { content: message },
            done: true,
          });
          flashNotice(message);
        }
      } finally {
        if (!runTemporary && persistedChatId && activeChatIdRef.current === persistedChatId) {
          void client.markChatRead(persistedChatId).catch(() => {});
        }
        if (generationRunIdRef.current === runId) {
          pendingToolRef.current?.({ action: 'reject' });
          abortRef.current = null;
          streamingRef.current = false;
          setIsStreaming(false);
        }
      }
    },
    [
      client,
      activeFolderId,
      models,
      user,
      userSettings,
      serverConfig,
      tools,
      systemPrompt,
      chatParams,
      features,
      selectedToolIds,
      selectedFilterIds,
      selectedSkillIds,
      flashNotice,
      requestToolInteraction,
    ],
  );

  const pasteClipboardImage = useCallback(async () => {
    if (!readyRef.current || chatLoadingRef.current) {
      flashNotice('Wait for the chat to finish loading.');
      return;
    }
    if (imagePasteInFlightRef.current) return;
    const session = chatSessionRef.current;
    const request = ++imagePasteSeqRef.current;
    const isCurrent = () => session === chatSessionRef.current && request === imagePasteSeqRef.current;
    imagePasteInFlightRef.current = true;
    flashNotice('Reading clipboard image...');
    try {
      const image = await readClipboardImage();
      if (!isCurrent()) return;
      if (!image) {
        flashNotice('No image in the clipboard.');
        return;
      }
      setAttachments((prev) => [...prev, {
        type: 'image',
        id: crypto.randomUUID(),
        name: image.filename,
        size: image.data.length,
        url: `data:${image.mimeType};base64,${image.data.toString('base64')}`,
      }]);
      setFocus('composer');
      flashNotice(`Attached ${image.filename}`);
    } catch (error) {
      if (isCurrent()) flashNotice(error instanceof Error ? error.message : 'Could not paste clipboard image.');
    } finally {
      imagePasteInFlightRef.current = false;
    }
  }, [flashNotice, setAttachments]);

  const toggleSidebar = useCallback(() => {
    setSidebarVisible(!sidebarVisible);
    if (sidebarVisible && focus === 'sidebar') {
      setSidebarSearching(false);
      setFocus('composer');
    }
  }, [focus, sidebarVisible]);

  const handlePaletteAction = useCallback(
    (actionId: string) => {
      setModal(null);
      switch (actionId) {
        case 'new_chat':
          startNewChat();
          break;
        case 'find_chats':
          setSidebarVisible(true);
          setFocus('sidebar');
          setSidebarSearching(true);
          break;
        case 'open_chat':
          runAction(openActiveChat);
          break;
        case 'toggle_temp':
          toggleTemporaryChat();
          break;
        case 'models':
          setModal({ kind: 'model', tab: 'models' });
          break;
        case 'system':
          setModal({ kind: 'model', tab: 'system' });
          break;
        case 'params':
          setModal({ kind: 'model', tab: 'params' });
          break;
        case 'reasoning':
          changeReasoningEffort();
          break;
        case 'rag':
          setModal({ kind: 'rag', tab: 'knowledge' });
          break;
        case 'paste_image':
          void pasteClipboardImage();
          break;
        case 'prompts':
          setModal({ kind: 'prompts' });
          break;
        case 'memories':
          setModal({ kind: 'memories' });
          break;
        case 'features':
          setModal({ kind: 'features' });
          break;
        case 'mcp':
          setModal({ kind: 'mcp' });
          break;
        case 'meta':
          setModal({ kind: 'meta' });
          break;
        case 'auth':
          setModal({ kind: 'auth' });
          break;
        case 'logout':
          runAction(handleLogout);
          break;
        case 'toggle_sidebar':
          toggleSidebar();
          break;
        case 'export':
          runAction(() => exportActiveChat());
          break;
        case 'quit':
          abortActiveGeneration();
          exit();
          break;
      }
    },
    [startNewChat, openActiveChat, toggleTemporaryChat, exportActiveChat, exit, abortActiveGeneration, handleLogout, runAction, pasteClipboardImage, changeReasoningEffort, toggleSidebar],
  );

  const resolveActiveModelId = useCallback((): string | undefined => {
    return (
      selectedModelId ??
      resolveDefaultModelId({
        folder: activeFolderId
          ? folders.find((f) => f.id === activeFolderId)
          : undefined,
        userSettings,
        serverConfig,
        models,
        fallbackModelId: connection.defaultModel,
      })
    );
  }, [
    selectedModelId,
    activeFolderId,
    folders,
    userSettings,
    serverConfig,
    models,
    connection.defaultModel,
  ]);

  const dispatchUserMessage = useCallback(
    async ({ text, attachments: files, clearedAttachmentKeys }: PendingMessage) => {
      const modelId = resolveActiveModelId();
      if (!modelId) {
        flashNotice('No model selected or available. Press Ctrl+P to pick or refresh models.');
        return;
      }
      if (!readyRef.current || chatLoadingRef.current) {
        flashNotice('Wait for the chat to finish loading.');
        return;
      }
      draftSeqRef.current += 1;

      const modelMeta = models.find((m) => m.id === modelId);
      const isFirstTurn = getActiveBranch(chatObj).length === 0;
      const baseChat = isFirstTurn
        ? { ...chatObj, title: text.replace(/\s+/g, ' ').trim().slice(0, 60) || 'Image', system: systemPrompt || undefined }
        : chatObj;
      const appended = appendUserAndAssistant(baseChat, text, modelId, {
        modelName: modelMeta?.name ?? modelId,
        files,
      });

      setChatObj(appended.chat);
      await runCompletionOnChat(
        appended.chat,
        activeChatId,
        appended.assistantMessageId,
        modelId,
        clearedAttachmentKeys,
      );
    },
    [
      resolveActiveModelId,
      flashNotice,
      models,
      chatObj,
      systemPrompt,
      runCompletionOnChat,
      activeChatId,
    ],
  );

  useEffect(() => {
    if (isStreaming || !shouldDrainQueueRef.current || queuedMessagesRef.current.length === 0) {
      return;
    }
    shouldDrainQueueRef.current = false;
    const [next, ...rest] = queuedMessagesRef.current;
    queuedMessagesRef.current = rest;
    setQueuedMessages(rest);
    if (next) {
      void dispatchUserMessage(next);
    }
  }, [isStreaming, queuedMessages, dispatchUserMessage]);

  const handleSendMessage = useCallback(
    async (rawText: string) => {
      const normalized = normalizeNewlines(rawText);
      const text = normalized.includes('\n') ? normalized : normalized.trim();
      if (!text.trim() && !attachments.some((attachment) => attachment.type === 'image')) {
        if (!streamingRef.current && readyRef.current && !chatLoadingRef.current) {
          const [next, ...rest] = queuedMessagesRef.current;
          if (next) {
            queuedMessagesRef.current = rest;
            setQueuedMessages(rest);
            await dispatchUserMessage(next);
          }
        }
        return;
      }

      if (text.startsWith('/') && !text.includes('\n')) {
        const [cmdName, ...rest] = text.split(/\s+/);
        const arg = rest.join(' ').trim();
        setSlashCompletion(null);
        setComposerValue('');

        switch (cmdName) {
          case '/quit':
          case '/exit':
            abortActiveGeneration();
            exit();
            return;
          case '/new':
            startNewChat();
            return;
          case '/open':
            await openActiveChat();
            return;
          case '/temp':
          case '/temporary':
            toggleTemporaryChat();
            return;
          case '/help':
            flashNotice(
              'Shortcuts: Ctrl+K palette | Ctrl+P models | Alt+T reasoning | Ctrl+O /open chat in browser | Ctrl+V paste image | Ctrl+B sidebar | Ctrl+N new | Ctrl+T temp | Tab focus/complete | Ctrl+C cancel/clear/exit | Esc stop/clear attachments',
            );
            return;
          case '/model':
            if (arg) {
              draftSeqRef.current += 1;
              setSelectedModelId(arg);
              updateChatSettings({ models: [arg] });
              applyDefaultsForModel(
                arg,
                models,
                serverConfig,
                userSettings,
                user,
                tools,
              );
              if (!activeFolderId) {
                void updateActiveProfileFields({ defaultModel: arg }, { profile: connection.profileName }).catch(() => {});
              }
              flashNotice(`Model set to ${arg}`);
            } else {
              setModal({ kind: 'model', tab: 'models' });
            }
            return;
          case '/system':
            if (arg) {
              setSystemPrompt(arg);
              updateChatSettings({ system: arg });
              flashNotice('Updated system prompt');
            } else {
              setModal({ kind: 'model', tab: 'system' });
            }
            return;
          case '/params':
            setModal({ kind: 'model', tab: 'params' });
            return;
          case '/reasoning':
            changeReasoningEffort(arg || undefined);
            return;
          case '/attach':
            if (!readyRef.current || chatLoadingRef.current) {
              flashNotice('Wait for the chat to finish loading.');
              return;
            }
            if (!arg) {
              setModal({ kind: 'rag', tab: 'upload' });
              return;
            }
            try {
              const session = chatSessionRef.current;
              flashNotice(`Uploading ${path.basename(arg)}...`);
              const uploaded = await client.uploadFile(arg);
              await client.waitForFileProcessed(uploaded.id);
              if (session !== chatSessionRef.current) return;
              setAttachments((prev) => [
                ...prev,
                {
                  type: 'file',
                  id: uploaded.id,
                  name: uploaded.filename ?? path.basename(arg),
                  file: { meta: uploaded.meta },
                },
              ]);
              flashNotice(`Attached ${uploaded.filename ?? arg}`);
            } catch (err) {
              flashNotice(err instanceof Error ? err.message : 'Upload failed');
            }
            return;
          case '/paste':
            await pasteClipboardImage();
            return;
          case '/knowledge':
            setModal({ kind: 'rag', tab: 'knowledge' });
            return;
          case '/prompt':
            setModal({ kind: 'prompts' });
            return;
          case '/memories':
            setModal({ kind: 'memories' });
            return;
          case '/tools':
          case '/features':
            setModal({ kind: 'features' });
            return;
          case '/mcp':
            setModal({ kind: 'mcp' });
            return;
          case '/tags':
            setModal({ kind: 'meta', tab: 'tags' });
            return;
          case '/folder':
            setModal({ kind: 'meta', tab: 'folder' });
            return;
          case '/auth':
            setModal({ kind: 'auth' });
            return;
          case '/logout':
            await handleLogout();
            return;
          case '/clear-attachments': {
            if (chatLoadingRef.current) {
              flashNotice('Wait for the chat to finish loading.');
              return;
            }
            const clearedKeys = new Set(draftRef.current.clearedAttachmentKeys);
            for (const key of getChatContextAttachments(chatObj).keys()) clearedKeys.add(key);
            for (const message of queuedMessagesRef.current) {
              for (const file of message.attachments) {
                if (!isImageAttachment(file)) clearedKeys.add(getAttachmentKey(file));
              }
            }
            updateDraft(current => ({ ...current, clearedAttachmentKeys: clearedKeys }));
            clearDraftAttachments();
            return;
          }
          case '/export':
            await exportActiveChat(arg || undefined);
            return;
          default:
            flashNotice(`Unknown command "${cmdName}". Try /help or Ctrl+K.`);
            return;
        }
      }

      if (imagePasteInFlightRef.current) {
        flashNotice('Wait for the image paste to finish.');
        return;
      }
      if (!readyRef.current || chatLoadingRef.current) {
        if (!initializationError) flashNotice('Wait for the chat to finish loading.');
        return;
      }
      const modelId = resolveActiveModelId();
      if (!modelId) {
        flashNotice('No model selected or available. Press Ctrl+P to pick or refresh models.');
        return;
      }

      setSlashCompletion(null);
      updateDraft(current => {
        if (attachments.length === 0) return { ...current, text: '' };
        const submittedAttachments = new Set(attachments);
        const clearedKeys = new Set(current.clearedAttachmentKeys);
        for (const file of attachments) clearedKeys.delete(getAttachmentKey(file));
        return {
          text: '',
          attachments: current.attachments.filter(file => !submittedAttachments.has(file)),
          clearedAttachmentKeys: clearedKeys,
        };
      });
      const message: PendingMessage = {
        id: crypto.randomUUID(),
        text,
        attachments,
        clearedAttachmentKeys: draftRef.current.clearedAttachmentKeys,
      };

      if (streamingRef.current || queuedMessagesRef.current.length > 0) {
        enqueueMessage(message);
        if (!streamingRef.current) {
          const [next, ...rest] = queuedMessagesRef.current;
          queuedMessagesRef.current = rest;
          setQueuedMessages(rest);
          if (next) await dispatchUserMessage(next);
        }
        return;
      }

      await dispatchUserMessage(message);
    },
    [
      exit,
      abortActiveGeneration,
      startNewChat,
      openActiveChat,
      toggleTemporaryChat,
      flashNotice,
      models,
      client,
      activeFolderId,
      applyDefaultsForModel,
      serverConfig,
      userSettings,
      user,
      tools,
      handleLogout,
      exportActiveChat,
      resolveActiveModelId,
      enqueueMessage,
      attachments,
      clearDraftAttachments,
      chatObj,
      dispatchUserMessage,
      initializationError,
      connection.profileName,
      updateChatSettings,
      pasteClipboardImage,
      changeReasoningEffort,
      setComposerValue,
      setAttachments,
      updateDraft,
    ],
  );

  const activeBranch = useMemo(() => getActiveBranch(chatObj), [chatObj]);
  const activeFolderName = useMemo(
    () =>
      activeFolderId
        ? folders.find((folder) => folder.id === activeFolderId)?.name
        : undefined,
    [activeFolderId, folders],
  );
  const displayNotice = ctrlCPending ? 'Press Ctrl+C again to exit' : notice ??
    (isLoadingChat ? 'Loading chat...' : null);
  const statusHeight = 3;
  // Keep the tooltip row reserved so notices do not shift the layout above it.
  const noticeHeight = 1;
  const composerFixedHeight = getComposerHeight(composerValue, attachments, queuedMessages.length) - 1;
  const composerProps: ComposerProps = {
    value: composerValue,
    onChange: handleComposerChange,
    onSubmit: (value) => runAction(() => handleSendMessage(value)),
    focused: focus === 'composer',
    isStreaming,
    isTemporary,
    reasoningEffort: chatParams.reasoning_effort,
    onToggleReasoningEffort: changeReasoningEffort,
    attachments,
    queuedMessages,
    slashCompletion,
    width: columns,
    maxInputRows: Math.max(1, Math.min(6, rows - statusHeight - noticeHeight - 8 - composerFixedHeight)),
  };
  const composerHeight = getComposerLayout(composerProps).height;
  const bodyHeight = Math.max(8, rows - statusHeight - composerHeight - noticeHeight);
  const sidebarWidth = sidebarVisible ? Math.min(36, Math.max(26, Math.floor(columns * 0.28))) : 0;
  const chatWidth = Math.max(30, columns - sidebarWidth);

  const modalContainerHeight = Math.max(8, rows - statusHeight - noticeHeight);
  const modalWidth = Math.min(84, Math.max(40, columns - 6));
  const modalHeight = Math.min(24, Math.max(12, modalContainerHeight - 2));
  // Yoga rounds centered half-cell offsets up, so odd leftover space sits above and left.
  const modalGapX = Math.max(0, columns - modalWidth);
  const modalGapY = Math.max(0, modalContainerHeight - modalHeight);
  const modalOriginX = Math.ceil(modalGapX / 2) + 1;
  const modalOriginY = statusHeight + Math.ceil(modalGapY / 2) + 1;

  useEffect(() => {
    const onMouse = (mouseEvt: MouseEvent) => {
      if (modal !== null) {
        return;
      }

      const bodyStartY = statusHeight + 1;
      const bodyEndY = statusHeight + bodyHeight;

      if (mouseEvt.action === 'wheel_up' || mouseEvt.action === 'wheel_down') {
        if (
          sidebarVisible &&
          mouseEvt.x <= sidebarWidth &&
          mouseEvt.y >= bodyStartY &&
          mouseEvt.y <= bodyEndY
        ) {
          setSidebarMouseRequest((prev) => ({
            seq: prev.seq + 1,
            action: mouseEvt.action === 'wheel_up' ? 'wheel_up' : 'wheel_down',
            localY: mouseEvt.y - bodyStartY,
            localX: mouseEvt.x - 1,
          }));
        } else if (mouseEvt.y >= bodyStartY && mouseEvt.y <= bodyEndY) {
          setChatScrollRequest((prev) => ({
            seq: prev.seq + 1,
            delta: mouseEvt.action === 'wheel_up' ? 3 : -3,
          }));
        }
        return;
      }

      if (mouseEvt.action === 'press' && mouseEvt.button === 0) {
        if (mouseEvt.y >= 1 && mouseEvt.y <= statusHeight) {
          const innerWidth = Math.max(20, columns - 4);
          const rightBudget = Math.min(Math.floor(innerWidth * 0.48), 60);
          const rightStartX = columns - 2 - rightBudget + 1;
          const modelLabel = selectedModelId ?? '(no model)';
          const modelStart = 13;
          const modelEnd = modelStart + modelLabel.length;
          const tempBadgeWidth = isTemporary ? 7 : 0;
          const badgeWidth =
            tempBadgeWidth +
            (features.web_search ? 6 : 0) +
            (features.code_interpreter ? 7 : 0) +
            (features.image_generation ? 6 : 0) +
            (features.memory ? 6 : 0) +
            (selectedToolIds.length > 0 ? `Tools:${selectedToolIds.length}`.length + 3 : 0) +
            (attachments.length > 0 ? `RAG:${attachments.length}`.length + 3 : 0);
          const accountText = `${user?.name ? `${user.name}@` : ''}${connection.profileName} (${connection.url.replace(/^https?:\/\//, '')})`;
          const contentStartX =
            rightStartX + Math.max(0, rightBudget - badgeWidth - accountText.length);
          const accountStartX = contentStartX + badgeWidth;
          const onTempBadge =
            isTemporary &&
            mouseEvt.x >= contentStartX &&
            mouseEvt.x < contentStartX + tempBadgeWidth;
          const onWebBadge =
            features.web_search &&
            mouseEvt.x >= contentStartX + tempBadgeWidth &&
            mouseEvt.x < contentStartX + tempBadgeWidth + 6;

          if (mouseEvt.x >= modelStart && mouseEvt.x <= modelEnd) {
            setModal({ kind: 'model', tab: 'models' });
          } else if (mouseEvt.x >= rightStartX) {
            if (onTempBadge) {
              toggleTemporaryChat();
            } else if (onWebBadge || mouseEvt.x >= accountStartX) {
              setModal({ kind: 'auth' });
            } else if (badgeWidth > 0) {
              setModal(
                attachments.length > 0
                  ? { kind: 'rag', tab: 'knowledge' }
                  : { kind: 'features' },
              );
            } else {
              setModal({ kind: 'auth' });
            }
          } else {
            setModal({ kind: 'palette' });
          }
          return;
        }

        if (mouseEvt.y >= bodyStartY && mouseEvt.y <= bodyEndY) {
          if (sidebarVisible && mouseEvt.x <= sidebarWidth) {
            setFocus('sidebar');
            setSidebarMouseRequest((prev) => ({
              seq: prev.seq + 1,
              action: 'click',
              localY: mouseEvt.y - bodyStartY,
              localX: mouseEvt.x - 1,
            }));
          } else {
            setFocus('chat');
          }
        } else if (mouseEvt.y > bodyEndY && mouseEvt.y <= bodyEndY + composerHeight) {
          setFocus('composer');
        }
      }
    };

    mouseEmitter.on('mouse', onMouse);
    return () => {
      mouseEmitter.removeListener('mouse', onMouse);
    };
  }, [
    modal,
    sidebarVisible,
    sidebarWidth,
    statusHeight,
    bodyHeight,
    composerHeight,
    columns,
    selectedModelId,
    isTemporary,
    toggleTemporaryChat,
    features,
    selectedToolIds.length,
    attachments.length,
    user?.name,
    connection.profileName,
    connection.url,
  ]);

  useInput((input, key) => {
    if (isSgrMouseInput(input) || key.eventType === 'release') {
      return;
    }
    if (key.ctrl && input === 'c') {
      if (copyActiveTextSelection()) {
        clearCtrlCPending();
        return;
      }
      const action = resolveCtrlCAction({
        hasModal: modal !== null,
        isStreaming,
        focus,
        composerValue,
        hasDraftAttachments: attachments.length > 0,
        ctrlCPending,
      });
      switch (action) {
        case 'close_modal':
          clearCtrlCPending();
          if (modal?.kind === 'tool') finishToolInteraction({ action: 'reject' });
          else setModal(null);
          break;
        case 'cancel_generation':
          clearCtrlCPending();
          stopGeneration();
          break;
        case 'focus_composer':
          clearCtrlCPending();
          setFocus('composer');
          break;
        case 'clear_composer':
          clearCtrlCPending();
          setSlashCompletion(null);
          setComposerValue('');
          break;
        case 'clear_attachments':
          clearCtrlCPending();
          clearDraftAttachments();
          break;
        case 'arm_exit':
          armCtrlCPending();
          break;
        case 'exit':
          clearCtrlCPending();
          abortActiveGeneration();
          exit();
          break;
      }
      return;
    }
    if (ctrlCPending) {
      clearCtrlCPending();
    }
  });

  useInput(
    (input, key) => {
      if (isSgrMouseInput(input) || key.eventType === 'release') {
        return;
      }
      if (key.ctrl && input === 'r' && initializationError) {
        sidebarRequestRef.current += 1;
        setNotice(null);
        setInitializationError(null);
        setInitializationAttempt((attempt) => attempt + 1);
        setFocus('composer');
        return;
      }
      if (key.escape) {
        if (isStreaming) stopGeneration();
        else if (focus === 'composer' && attachments.length > 0) clearDraftAttachments();
        return;
      }
      if (key.ctrl && input === 'x' && queuedMessagesRef.current.length > 0) {
        clearQueue();
        flashNotice('Cleared queued messages');
        return;
      }
      if (key.ctrl && input === 'k') {
        setModal((m) => (m?.kind === 'palette' ? null : { kind: 'palette' }));
        return;
      }
      if (key.ctrl && input === 'o') {
        runAction(openActiveChat);
        return;
      }
      if (key.ctrl && input === 'v' && focus === 'composer') {
        void pasteClipboardImage();
        return;
      }
      if (key.meta && input === 't' && !key.ctrl && !key.super) {
        changeReasoningEffort();
        return;
      }
      if (
        (key.ctrl && input === 'm') ||
        (key.ctrl && input === 'p') ||
        (key.meta && input === 'm')
      ) {
        setModal((m) =>
          m?.kind === 'model' ? null : { kind: 'model', tab: 'models' },
        );
        return;
      }
      if (key.tab) {
        if (focus === 'composer' && isTypingSlashCommand(composerValue)) {
          const completion = resolveSlashTabCompletion(
            composerValue,
            slashCompletion,
            key.shift,
          );
          if (completion) {
            setSlashCompletion(completion.nextState);
            setComposerValue(completion.nextValue);
          }
          return;
        }
        setFocus((prev) => {
          if (key.shift) {
            if (prev === 'composer') return 'chat';
            if (prev === 'chat') return sidebarVisible ? 'sidebar' : 'composer';
            return 'composer';
          }
          if (prev === 'composer') return sidebarVisible ? 'sidebar' : 'chat';
          if (prev === 'sidebar') return 'chat';
          return 'composer';
        });
        return;
      }
      if (key.ctrl && input === 'b') {
        toggleSidebar();
        return;
      }
      if (key.ctrl && input === 'n') {
        startNewChat();
        return;
      }
      if (key.ctrl && input === 't') {
        toggleTemporaryChat();
      }
    },
    { isActive: modal === null },
  );

  return (
    <Box flexDirection="column" width={columns} height={rows}>
      <StatusBar
        serverUrl={connection.url}
        profileName={connection.profileName}
        userName={user?.name}
        modelId={selectedModelId}
        chatTitle={pendingChat?.title ?? chatObj.title}
        folderName={activeFolderName}
        isTemporary={isTemporary}
        features={features}
        attachments={attachments}
        selectedToolCount={selectedToolIds.length}
        width={columns}
      />

      {modal ? (
        <Box
          flexGrow={1}
          justifyContent="center"
          alignItems="center"
          width={columns}
          height={modalContainerHeight}
        >
          {modal.kind === 'tool' && (
            <ToolInteractionModal
              key={modal.request.id}
              request={modal.request}
              width={modalWidth}
              height={modalHeight}
              onRespond={finishToolInteraction}
            />
          )}
          {modal.kind === 'palette' && (
            <CommandPaletteModal
              commands={PALETTE_COMMANDS}
              width={modalWidth}
              height={modalHeight}
              originX={modalOriginX}
              originY={modalOriginY}
              onSelect={handlePaletteAction}
              onClose={() => setModal(null)}
            />
          )}
          {modal.kind === 'model' && (
            <ModelModal
              models={models}
              selectedModelId={selectedModelId}
              systemPrompt={systemPrompt}
              params={chatParams}
              initialTab={modal.tab}
              width={modalWidth}
              height={modalHeight}
              originX={modalOriginX}
              originY={modalOriginY}
              onSelectModel={(modelId) => {
                draftSeqRef.current += 1;
                setSelectedModelId(modelId);
                updateChatSettings({ models: [modelId] });
                applyDefaultsForModel(
                  modelId,
                  models,
                  serverConfig,
                  userSettings,
                  user,
                  tools,
                );
                if (!activeFolderId) {
                  void updateActiveProfileFields({ defaultModel: modelId }, { profile: connection.profileName }).catch(() => {});
                }
                flashNotice(`Model set to ${modelId}`);
              }}
              onSaveSettings={(nextSys, nextParams) => {
                setSystemPrompt(nextSys);
                setChatParams(nextParams);
                updateChatSettings({ system: nextSys, params: nextParams });
                flashNotice('Updated system prompt and parameters');
              }}
              onRefreshModels={refreshModels}
              onClose={() => setModal(null)}
            />
          )}
          {modal.kind === 'rag' && (
            <RagModal
              client={client}
              attachments={attachments}
              initialTab={modal.tab}
              width={modalWidth}
              height={modalHeight}
              originX={modalOriginX}
              originY={modalOriginY}
              onToggleAttachment={(att) => {
                setAttachments((prev) => {
                  const exists = prev.some(
                    (x) => x.type === att.type && x.id === att.id,
                  );
                  return exists
                    ? prev.filter((x) => !(x.type === att.type && x.id === att.id))
                    : [...prev, att];
                });
              }}
              onClose={() => setModal(null)}
            />
          )}
          {modal.kind === 'prompts' && (
            <PromptsModal
              client={client}
              width={modalWidth}
              height={modalHeight}
              originX={modalOriginX}
              originY={modalOriginY}
              onApplyPrompt={(content) => {
                setComposerValue((prev) => (prev ? `${prev}\n${content}` : content));
                setFocus('composer');
              }}
              onClose={() => setModal(null)}
            />
          )}
          {modal.kind === 'memories' && (
            <MemoriesModal
              client={client}
              width={modalWidth}
              height={modalHeight}
              originX={modalOriginX}
              originY={modalOriginY}
              onClose={() => setModal(null)}
            />
          )}
          {modal.kind === 'features' && (
            <FeaturesToolsModal
              features={features}
              selectedToolIds={selectedToolIds}
              selectedModel={models.find((m) => m.id === selectedModelId)}
              serverConfig={serverConfig}
              user={user}
              userSettings={userSettings}
              tools={tools}
              functionCalling={chatParams.function_calling ?? 'default'}
              modelFunctionCalling={
                models.find((m) => m.id === selectedModelId)?.info?.params?.function_calling ??
                undefined
              }
              width={modalWidth}
              height={modalHeight}
              originX={modalOriginX}
              originY={modalOriginY}
              onToggleFeature={(key) =>
                setFeatures((prev) => ({ ...prev, [key]: !prev[key] }))
              }
              onToggleTool={(toolId) =>
                setSelectedToolIds((prev) =>
                  prev.includes(toolId)
                    ? prev.filter((id) => id !== toolId)
                    : [...prev, toolId],
                )
              }
              onCycleFunctionCalling={() => {
                const current = chatParams.function_calling;
                const next = current === 'native' ? 'legacy' : current === 'legacy' ? undefined : 'native';
                const { function_calling: _current, ...rest } = chatParams;
                const params: ChatParams = next ? { ...rest, function_calling: next } : rest;
                setChatParams(params);
                updateChatSettings({ params });
              }}
              onRefreshTools={refreshTools}
              onConnectTool={(tool) => runAction(() => connectMcpTool(tool))}
              onClose={() => setModal(null)}
            />
          )}
          {modal.kind === 'mcp' && (
            <McpSettingsModal
              width={modalWidth}
              height={modalHeight}
              originX={modalOriginX}
              originY={modalOriginY}
              onClose={() => setModal(null)}
            />
          )}
          {modal.kind === 'meta' && (
            <ChatMetaModal
              client={client}
              chatId={modal.targetChatId ?? activeChatId}
              isTemporary={isTemporary && !modal.targetChatId}
              folders={folders}
              currentFolderId={activeFolderId}
              initialTab={modal.tab}
              width={modalWidth}
              height={modalHeight}
              originX={modalOriginX}
              originY={modalOriginY}
              onUpdated={(folderId, createdFolder) => {
                if (createdFolder) {
                  setFolders((prev) =>
                    prev.some((folder) => folder.id === createdFolder.id)
                      ? prev
                      : [...prev, createdFolder].sort((a, b) =>
                          a.name.localeCompare(b.name, undefined, {
                            sensitivity: 'base',
                            numeric: true,
                          }),
                        ),
                  );
                }
                void refreshSidebarRef.current();
                if (folderId === undefined) {
                  return;
                }
                const targetChatId = modal.targetChatId ?? activeChatId;
                if (targetChatId && targetChatId === activeChatId) {
                  setActiveFolderId(folderId);
                }
              }}
              onClose={() => setModal(null)}
            />
          )}
          {modal.kind === 'auth' && (
            <AuthProfilesModal
              client={client}
              connection={connection}
              user={user}
              width={modalWidth}
              height={modalHeight}
              originX={modalOriginX}
              originY={modalOriginY}
              onOpenLogin={() => {
                abortActiveGeneration();
                onSwitchAccount?.();
              }}
              onLogout={() => runAction(handleLogout)}
              onClose={() => setModal(null)}
            />
          )}
        </Box>
      ) : (
        <>
          <Box flexDirection="row" height={bodyHeight} width={columns}>
            {sidebarVisible && (
              <Sidebar
                rootChats={rootChats}
                pinnedChats={pinnedChats}
                historyChats={visibleHistory?.chats ?? []}
                loadingHistory={Boolean(historyKey && (!visibleHistory || visibleHistory.loading))}
                hasMoreHistory={visibleHistory?.nextPage !== undefined}
                folders={folders}
                folderChats={folderChats}
                activeChatId={pendingChat?.id ?? activeChatId}
                activeDraftFolderId={isReady && !pendingChat && !activeChatId ? activeFolderId : undefined}
                filter={sidebarFilter}
                searchQuery={sidebarSearch}
                searching={sidebarSearching}
                focused={focus === 'sidebar'}
                externalMouse={sidebarMouseRequest}
                width={sidebarWidth}
                height={bodyHeight}
                onChangeFilter={(filter) => {
                  setSidebarFilter(filter);
                  setSidebarSearch('');
                  setSidebarSearching(false);
                }}
                onSearchFocusChange={setSidebarSearching}
                onSearchChange={setSidebarSearch}
                onLoadMoreHistory={() => {
                  if (visibleHistory?.nextPage !== undefined) void loadHistoryPage(visibleHistory.nextPage);
                }}
                onSelectChat={(id) => void loadChat(id)}
                onToggleFolder={(folder) => {
                  const nextExpanded = !(folder.is_expanded ?? false);
                  setFolders((prev) =>
                    prev.map((f) =>
                      f.id === folder.id ? { ...f, is_expanded: nextExpanded } : f,
                    ),
                  );
                  void client
                    .setFolderExpanded(folder.id, nextExpanded)
                    .catch(() => {});
                  if (nextExpanded && !(folderChats[folder.id]?.length)) {
                    void client
                      .listAllFolderChats(folder.id)
                      .then((items) =>
                        setFolderChats((prev) => ({ ...prev, [folder.id]: items })),
                      )
                      .catch(() => {});
                  }
                }}
                onCreateFolder={(name) => {
                  void client
                    .createFolder(name)
                    .then(() => {
                      flashNotice(`Created folder "${name}"`);
                      return refreshSidebarRef.current();
                    })
                    .catch((err: unknown) =>
                      flashNotice(err instanceof Error ? err.message : 'Create folder failed'),
                    );
                }}
                onRenameFolder={(folderId, name) => {
                  void client
                    .renameFolder(folderId, name)
                    .then(() => refreshSidebarRef.current())
                    .catch((err: unknown) =>
                      flashNotice(err instanceof Error ? err.message : 'Rename folder failed'),
                    );
                }}
                onDeleteFolder={(folderId) => {
                  void client
                    .deleteFolder(folderId)
                    .then(() => {
                      setActiveFolderId((current) => current === folderId ? null : current);
                      return refreshSidebarRef.current();
                    })
                    .catch((err: unknown) =>
                      flashNotice(err instanceof Error ? err.message : 'Delete folder failed'),
                    );
                }}
                onNewChat={startNewChat}
                onRefresh={() => void refreshSidebarRef.current()}
                onPinChat={(id) => runAction(() => client.togglePinChat(id).then(() => refreshSidebarRef.current()))}
                onArchiveChat={(id) =>
                  runAction(() => client.toggleArchiveChat(id).then(() => refreshSidebarRef.current()))
                }
                onForkChat={(id) =>
                  runAction(() => client.forkChat(id).then(async (forked) => {
                    void refreshSidebarRef.current();
                    await loadChat(forked.id);
                  }))
                }
                onDeleteChat={(id) => {
                  const active = id === activeChatIdRef.current;
                  if (active && !canNavigate()) return;
                  if (deletingChatIdsRef.current.has(id)) return;
                  deletingChatIdsRef.current.add(id);
                  const session = chatSessionRef.current;
                  if (active) {
                    abortActiveGeneration();
                    chatLoadingRef.current = true;
                    setIsLoadingChat(true);
                  }
                  runAction(async () => {
                    try {
                      await client.deleteChat(id);
                      if (id === activeChatIdRef.current) startNewChat();
                      inactiveDraftsRef.current.delete(id);
                      await refreshSidebarRef.current();
                    } finally {
                      deletingChatIdsRef.current.delete(id);
                      if (active && session === chatSessionRef.current) {
                        chatLoadingRef.current = false;
                        setIsLoadingChat(false);
                      }
                    }
                  });
                }}
                onRenameChat={(id, newTitle) => {
                  runAction(async () => {
                    await client.updateChat(id, { title: newTitle });
                    if (id === activeChatIdRef.current) {
                      renamedTitleRef.current = { chatId: id, title: newTitle };
                      setChatObj((prev) => ({ ...prev, title: newTitle }));
                      void client.markChatRead(id);
                    }
                    await refreshSidebarRef.current();
                  });
                }}
                onMoveChatFolder={(chatId) => {
                  setModal({ kind: 'meta', targetChatId: chatId, tab: 'folder' });
                }}
              />
            )}

            {pendingChat || !isReady ? (
              <Box
                flexDirection="column"
                width={chatWidth}
                height={bodyHeight}
                borderStyle="single"
                borderColor={focus === 'chat' ? 'cyan' : 'gray'}
                paddingX={1}
              >
                {initializationError ? (
                  <>
                    <Text color="yellow" wrap="truncate-end">{initializationError}</Text>
                    <Text color="cyan">Retry connection (Ctrl+R)</Text>
                  </>
                ) : (
                  <Text color="cyan">{isReady ? 'Loading chat...' : 'Connecting...'}</Text>
                )}
              </Box>
            ) : <ChatView
              chatKey={activeChatId ?? (isTemporary ? 'temp' : 'draft')}
              chat={chatObj}
              messages={activeBranch}
              isStreaming={isStreaming}
              isTemporary={isTemporary}
              focused={focus === 'chat'}
              allowArrowScroll={focus === 'composer' && composerValue === '' && modal === null}
              editLastMessageOnUp={focus === 'composer' && composerValue === '' && isReady && !isLoadingChat}
              onStartEditing={() => setFocus('chat')}
              externalScroll={chatScrollRequest}
              originX={sidebarWidth + 1}
              originY={statusHeight + 1}
              mouseActive={modal === null}
              serverUrl={connection.url}
              loadImage={loadImage}
              width={chatWidth}
              height={bodyHeight}
              onEditUserMessage={(msgId, newContent) => {
                if (streamingRef.current || chatLoadingRef.current || !readyRef.current) return;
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
                if (streamingRef.current || chatLoadingRef.current || !readyRef.current) return;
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
                if (streamingRef.current) return;
                const switched = switchBranch(chatObj, msgId, dir);
                setChatObj(switched);
                if (activeChatId && !isTemporary) {
                  void client
                    .updateChat(activeChatId, switched)
                    .then(() => client.markChatRead(activeChatId))
                    .catch(() => {});
                }
              }}
              onCopyMessage={(content) => {
                void copyToClipboard(content).then((ok) => {
                  flashNotice(ok ? 'Copied message to clipboard' : 'Clipboard copy unavailable');
                });
              }}
              onCopySelection={(content) => {
                void copyToClipboard(content).then((ok) => {
                  flashNotice(ok ? 'Copied selection to clipboard' : 'Clipboard copy unavailable');
                });
              }}
              onOpenUrl={(url) => {
                void openExternalUrl(url).then((ok) => {
                  flashNotice(ok ? `Opened ${url}` : `Could not open ${url}`);
                });
              }}
            />}
          </Box>

          <Composer {...composerProps} />
        </>
      )}

      <Box paddingX={1} width={columns} height={1} flexShrink={0}>
        <Text
          color={displayNotice ? 'yellow' : undefined}
          dimColor={!displayNotice}
          wrap="truncate-end"
        >
          {displayNotice ??
            (isStreaming
              ? STREAMING_TOOLTIP
              : isTemporary
                ? isTemporaryChatEnforced(user)
                  ? TEMP_ENFORCED_TOOLTIP
                  : TEMP_TOOLTIP
                : DEFAULT_TOOLTIP)}
        </Text>
      </Box>
    </Box>
  );
}
