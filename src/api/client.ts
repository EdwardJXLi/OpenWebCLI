import fs from 'node:fs/promises';
import path from 'node:path';
import { parseSseStream } from './sse.js';
import type {
  ChatCompletionRequest,
  ChatObject,
  ChatResponse,
  ChatTitleIdResponse,
  FileItem,
  FileProcessStatus,
  FolderItem,
  KnowledgeItem,
  MemoryItem,
  OpenWebUIModel,
  PromptItem,
  ServerConfig,
  SessionUser,
  SigninResult,
  StreamEvent,
  TagItem,
  ToolItem,
  UserSettings,
} from './types.js';

export class ApiError extends Error {
  readonly status: number;
  readonly detail: string;
  readonly headers?: Headers;

  constructor(status: number, detail: string, headers?: Headers) {
    super(`HTTP ${status}: ${detail}`);
    this.name = 'ApiError';
    this.status = status;
    this.detail = detail;
    this.headers = headers;
  }
}

export interface ClientOptions {
  url: string;
  token?: string;
  headers?: Record<string, string>;
  fetchImpl?: typeof fetch;
}

export class OpenWebUIClient {
  readonly baseUrl: string;
  private token?: string;
  private extraHeaders: Record<string, string>;
  private fetchImpl: typeof fetch;

  constructor(options: ClientOptions) {
    this.baseUrl = options.url.replace(/\/+$/, '');
    this.token = options.token;
    this.extraHeaders = options.headers ? { ...options.headers } : {};
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  setToken(token: string | undefined): void {
    this.token = token;
  }

  getToken(): string | undefined {
    return this.token;
  }

  private buildHeaders(
    initHeaders?: Record<string, string>,
    omitJsonContentType = false,
  ): Record<string, string> {
    const headers: Record<string, string> = {
      Accept: 'application/json',
      ...this.extraHeaders,
    };
    if (!omitJsonContentType) {
      headers['Content-Type'] = 'application/json';
    }
    if (this.token) {
      headers.Authorization = `Bearer ${this.token}`;
    }
    if (initHeaders) {
      Object.assign(headers, initHeaders);
    }
    return headers;
  }

  private async request<T>(
    endpoint: string,
    options: {
      method?: string;
      body?: unknown;
      rawBody?: BodyInit;
      headers?: Record<string, string>;
      signal?: AbortSignal;
      omitJsonContentType?: boolean;
    } = {},
  ): Promise<T> {
    const url = `${this.baseUrl}${endpoint}`;
    const hasRawBody = options.rawBody !== undefined;
    const res = await this.fetchImpl(url, {
      method: options.method ?? 'GET',
      headers: this.buildHeaders(options.headers, hasRawBody || options.omitJsonContentType),
      body: hasRawBody
        ? options.rawBody
        : options.body !== undefined
          ? JSON.stringify(options.body)
          : undefined,
      signal: options.signal,
    });

    if (!res.ok) {
      let detail = res.statusText || 'Request failed';
      try {
        const text = await res.text();
        if (text) {
          try {
            const json = JSON.parse(text) as { detail?: unknown; message?: unknown; error?: unknown };
            if (typeof json.detail === 'string') {
              detail = json.detail;
            } else if (typeof json.message === 'string') {
              detail = json.message;
            } else if (typeof json.error === 'string') {
              detail = json.error;
            } else {
              detail = text;
            }
          } catch {
            detail = text;
          }
        }
      } catch {
        // Keep statusText
      }
      throw new ApiError(res.status, detail, res.headers);
    }

    if (res.status === 204) {
      return undefined as T;
    }

    const contentType = res.headers.get('content-type') ?? '';
    if (contentType.includes('application/json')) {
      return (await res.json()) as T;
    }
    return (await res.text()) as T;
  }

  // Server info & config
  async getHealth(): Promise<unknown> {
    return this.request('/health');
  }

  async getVersion(): Promise<{ version: string }> {
    return this.request('/api/version');
  }

  async getConfig(): Promise<ServerConfig> {
    return this.request('/api/config');
  }

  // Authentication & user
  async signin(email: string, password: string): Promise<SigninResult> {
    return this.request('/api/v1/auths/signin', {
      method: 'POST',
      body: { email, password },
    });
  }

  async signup(name: string, email: string, password: string): Promise<SigninResult> {
    return this.request('/api/v1/auths/signup', {
      method: 'POST',
      body: { name, email, password },
    });
  }

  async ldapSignin(user: string, password: string): Promise<SigninResult> {
    return this.request('/api/v1/auths/ldap', {
      method: 'POST',
      body: { user, password },
    });
  }

  async verifyMfa(challengeToken: string, code: string): Promise<SigninResult> {
    return this.request('/api/v1/auths/mfa/verify', {
      method: 'POST',
      body: { code },
      headers: {
        Cookie: `owui_mfa_challenge=${challengeToken}`,
      },
    });
  }

  async exchangeOAuthToken(provider: string, token: string): Promise<SigninResult> {
    return this.request(`/api/v1/auths/oauth/${encodeURIComponent(provider)}/token/exchange`, {
      method: 'POST',
      body: { token },
    });
  }

  async getSessionUser(): Promise<SessionUser> {
    return this.request('/api/v1/auths/');
  }

  async signout(): Promise<void> {
    await this.request('/api/v1/auths/signout', { method: 'POST' });
  }

  async getApiKey(): Promise<{ api_key?: string | null }> {
    return this.request('/api/v1/auths/api_key');
  }

  async createApiKey(): Promise<{ api_key: string }> {
    return this.request('/api/v1/auths/api_key', { method: 'POST' });
  }

  async deleteApiKey(): Promise<boolean> {
    return this.request('/api/v1/auths/api_key', { method: 'DELETE' });
  }

  async getUserSettings(): Promise<UserSettings> {
    return this.request('/api/v1/users/user/settings');
  }

  async updateUserSettings(settings: UserSettings): Promise<UserSettings> {
    return this.request('/api/v1/users/user/settings/update', {
      method: 'POST',
      body: settings,
    });
  }

  // Models
  async listModels(): Promise<OpenWebUIModel[]> {
    const res = await this.request<
      { data?: OpenWebUIModel[]; items?: OpenWebUIModel[] } | OpenWebUIModel[]
    >('/api/models');
    if (Array.isArray(res)) {
      return res;
    }
    return res.data ?? res.items ?? [];
  }

  async listBaseModels(): Promise<OpenWebUIModel[]> {
    const res = await this.request<
      { data?: OpenWebUIModel[]; items?: OpenWebUIModel[] } | OpenWebUIModel[]
    >('/api/models/base');
    if (Array.isArray(res)) {
      return res;
    }
    return res.data ?? res.items ?? [];
  }

  async getModel(modelId: string): Promise<OpenWebUIModel | null> {
    try {
      const qs = new URLSearchParams({ id: modelId });
      return await this.request(`/api/v1/models/model?${qs.toString()}`);
    } catch {
      return null;
    }
  }

  private async extractErrorDetail(res: Response): Promise<string> {
    let detail = res.statusText || 'Request failed';
    try {
      const text = await res.text();
      if (text) {
        try {
          const json = JSON.parse(text) as {
            detail?: unknown;
            message?: unknown;
            error?: { message?: unknown } | unknown;
          };
          if (typeof json.detail === 'string') {
            detail = json.detail;
          } else if (typeof json.message === 'string') {
            detail = json.message;
          } else if (
            json.error &&
            typeof json.error === 'object' &&
            'message' in json.error &&
            typeof json.error.message === 'string'
          ) {
            detail = json.error.message;
          } else if (typeof json.error === 'string') {
            detail = json.error;
          } else {
            detail = text;
          }
        } catch {
          detail = text;
        }
      }
    } catch {
      // Keep statusText
    }
    return detail;
  }

  // Chat Completions & Tasks
  async *streamChatCompletion(
    payload: ChatCompletionRequest,
    signal?: AbortSignal,
  ): AsyncGenerator<StreamEvent, void, unknown> {
    const res = await this.fetchImpl(`${this.baseUrl}/api/chat/completions`, {
      method: 'POST',
      headers: this.buildHeaders({ Accept: 'text/event-stream' }),
      body: JSON.stringify({ ...payload, stream: true }),
      signal,
    });

    if (!res.ok) {
      const detail = await this.extractErrorDetail(res);
      throw new ApiError(res.status, detail, res.headers);
    }

    const contentType = res.headers.get('content-type') ?? '';
    if (contentType.includes('application/json')) {
      const json = (await res.json()) as {
        choices?: Array<{ message?: { content?: string; reasoning_content?: string } }>;
        sources?: unknown[];
        usage?: Record<string, number>;
      } | null;
      const msg = json?.choices?.[0]?.message;
      if (msg?.reasoning_content) {
        yield { type: 'reasoning', content: msg.reasoning_content };
      }
      if (msg?.content) {
        yield { type: 'delta', content: msg.content };
      }
      if (json?.usage) {
        yield { type: 'usage', usage: json.usage };
      }
      yield { type: 'done' };
      return;
    }

    if (!res.body) {
      throw new ApiError(500, 'Empty response body from completion stream');
    }

    yield* parseSseStream(res.body);
  }

  async runPersistedChatCompletion(
    payload: ChatCompletionRequest & { chat_id: string; id: string },
    callbacks: {
      onChatUpdate?: (chat: ChatResponse) => void;
      onStreamEvent?: (event: StreamEvent) => void;
      pollIntervalMs?: number;
      signal?: AbortSignal;
    } = {},
  ): Promise<{ mode: 'persisted'; chat: ChatResponse } | { mode: 'sse' }> {
    const res = await this.fetchImpl(`${this.baseUrl}/api/chat/completions`, {
      method: 'POST',
      headers: this.buildHeaders({ Accept: 'application/json, text/event-stream' }),
      body: JSON.stringify({ ...payload, stream: true }),
      signal: callbacks.signal,
    });

    if (!res.ok) {
      const detail = await this.extractErrorDetail(res);
      throw new ApiError(res.status, detail, res.headers);
    }

    const contentType = res.headers.get('content-type') ?? '';
    if (!contentType.includes('application/json')) {
      if (!res.body) {
        throw new ApiError(500, 'Empty response body from completion stream');
      }
      for await (const evt of parseSseStream(res.body)) {
        callbacks.onStreamEvent?.(evt);
      }
      return { mode: 'sse' };
    }

    const rawText = await res.text();
    const json = rawText ? (JSON.parse(rawText) as Record<string, unknown> | null) : null;

    if (json && Array.isArray(json.choices)) {
      const choices = json.choices as Array<{
        message?: { content?: string; reasoning_content?: string };
      }>;
      const msg = choices[0]?.message;
      if (msg?.reasoning_content) {
        callbacks.onStreamEvent?.({ type: 'reasoning', content: msg.reasoning_content });
      }
      if (msg?.content) {
        callbacks.onStreamEvent?.({ type: 'delta', content: msg.content });
      }
      if (json.usage && typeof json.usage === 'object') {
        callbacks.onStreamEvent?.({
          type: 'usage',
          usage: json.usage as Record<string, number>,
        });
      }
      callbacks.onStreamEvent?.({ type: 'done' });
      return { mode: 'sse' };
    }

    // OpenWebUI Path A accepted the background task (or finished synchronously returning null).
    const pollMs = callbacks.pollIntervalMs ?? 300;
    const chatId = payload.chat_id;
    const targetMsgId = payload.id;

    if (json && json.status === true) {
      let emptyTaskChecks = 0;
      const resolvedCallIds = new Set<string>();
      while (!callbacks.signal?.aborted) {
        const [tasksRes, chatRes] = await Promise.all([
          this.getChatTasks(chatId).catch(() => ({ task_ids: [] as string[] })),
          this.getChat(chatId).catch(() => null),
        ]);

        if (chatRes) {
          callbacks.onChatUpdate?.(chatRes);
          const msg = chatRes.chat?.history?.messages?.[targetMsgId];
          const output = Array.isArray(msg?.output) ? msg.output : [];
          const pendingCalls = output.filter(
            (item) =>
              item?.type === 'function_call' &&
              item.status === 'pending' &&
              item.name !== 'ask_user' &&
              (item.call_id || item.id) &&
              !resolvedCallIds.has(String(item.call_id || item.id)),
          );

          if (pendingCalls.length > 0 && payload.params?.tool_approval_mode === 'full') {
            for (const call of pendingCalls) {
              const cid = String(call.call_id || call.id);
              resolvedCallIds.add(cid);
              await this.resolveToolCall(chatId, targetMsgId, {
                call_id: cid,
                action: 'approve',
              }).catch(() => {});
            }
            emptyTaskChecks = 0;
            await new Promise((resolve) => setTimeout(resolve, pollMs));
            continue;
          }

          const activeTasks = tasksRes.task_ids?.length ?? 0;
          if (activeTasks === 0 && msg && msg.done !== false) {
            return { mode: 'persisted', chat: chatRes };
          }
          if (activeTasks === 0) {
            emptyTaskChecks += 1;
            if (emptyTaskChecks >= 3) {
              return { mode: 'persisted', chat: chatRes };
            }
          } else {
            emptyTaskChecks = 0;
          }
        } else if ((tasksRes.task_ids?.length ?? 0) === 0) {
          emptyTaskChecks += 1;
          if (emptyTaskChecks >= 3) {
            break;
          }
        }

        await new Promise((resolve) => setTimeout(resolve, pollMs));
      }
    }

    const finalChat = await this.getChat(chatId);
    callbacks.onChatUpdate?.(finalChat);
    return { mode: 'persisted', chat: finalChat };
  }

  async chatCompletion(
    payload: ChatCompletionRequest,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    return this.request('/api/chat/completions', {
      method: 'POST',
      body: { ...payload, stream: false },
      signal,
    });
  }

  async finalizeChatCompleted(payload: {
    model: string;
    messages: Array<{ id?: string; role: string; content: string }>;
    chat_id?: string;
    id?: string;
    session_id?: string;
  }): Promise<unknown> {
    return this.request('/api/chat/completed', {
      method: 'POST',
      body: payload,
    });
  }

  async getChatTasks(chatId: string): Promise<{ task_ids?: string[] }> {
    return this.request(`/api/tasks/chat/${encodeURIComponent(chatId)}`);
  }

  async stopChatTasks(chatId: string): Promise<unknown> {
    return this.request(`/api/tasks/chat/${encodeURIComponent(chatId)}/stop`, {
      method: 'POST',
    });
  }

  async resolveToolCall(
    chatId: string,
    messageId: string,
    form: {
      call_id: string;
      action: 'approve' | 'reject' | 'answer';
      answers?: unknown;
      timed_out?: boolean;
    },
  ): Promise<Record<string, unknown>> {
    return this.request(
      `/api/v1/chats/${encodeURIComponent(chatId)}/messages/${encodeURIComponent(messageId)}/resolve`,
      {
        method: 'POST',
        body: form,
      },
    );
  }

  // Chats CRUD & actions
  async listChats(
    page?: number,
    options: { includeFolders?: boolean; includePinned?: boolean } = {},
  ): Promise<ChatTitleIdResponse[]> {
    const qs = new URLSearchParams();
    if (page !== undefined) {
      qs.set('page', String(page));
    }
    if (options.includeFolders !== undefined) {
      qs.set('include_folders', String(options.includeFolders));
    }
    if (options.includePinned !== undefined) {
      qs.set('include_pinned', String(options.includePinned));
    }
    const suffix = qs.toString();
    return this.request(`/api/v1/chats/${suffix ? `?${suffix}` : ''}`);
  }

  async listFolderChats(folderId: string, page = 1): Promise<ChatTitleIdResponse[]> {
    const qs = new URLSearchParams({ page: String(page) });
    return this.request(
      `/api/v1/chats/folder/${encodeURIComponent(folderId)}/list?${qs.toString()}`,
    );
  }

  async listAllFolderChats(
    folderId: string,
    maxPages = 50,
  ): Promise<ChatTitleIdResponse[]> {
    const pageSize = 10; // OpenWebUI hardcodes limit=10 on /folder/{id}/list
    const seen = new Set<string>();
    const all: ChatTitleIdResponse[] = [];

    for (let page = 1; page <= maxPages; page++) {
      const batch = await this.listFolderChats(folderId, page);
      for (const item of batch) {
        if (!seen.has(item.id)) {
          seen.add(item.id);
          all.push(item);
        }
      }
      if (batch.length < pageSize) {
        break;
      }
    }

    return all;
  }

  async listPinnedChats(): Promise<ChatTitleIdResponse[]> {
    return this.request('/api/v1/chats/pinned');
  }

  async listArchivedChats(page = 1): Promise<ChatTitleIdResponse[]> {
    return this.request(`/api/v1/chats/archived?page=${page}`);
  }

  async searchChats(text: string, page = 1): Promise<ChatTitleIdResponse[]> {
    const qs = new URLSearchParams({ text, page: String(page) });
    return this.request(`/api/v1/chats/search?${qs.toString()}`);
  }

  async getChat(chatId: string): Promise<ChatResponse> {
    return this.request(`/api/v1/chats/${encodeURIComponent(chatId)}`);
  }

  private socketAuthToken(): string | undefined {
    if (this.token) {
      return this.token;
    }
    for (const [name, value] of Object.entries(this.extraHeaders)) {
      if (name.toLowerCase() === 'authorization') {
        const match = /^Bearer\s+(.+)$/i.exec(value.trim());
        if (match?.[1]) {
          return match[1];
        }
      }
    }
    return undefined;
  }

  private socketIoUrl(): string {
    const url = new URL(this.baseUrl);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    url.pathname = `${url.pathname.replace(/\/+$/, '')}/ws/socket.io/`;
    url.search = '';
    url.hash = '';
    url.searchParams.set('EIO', '4');
    url.searchParams.set('transport', 'websocket');
    return url.toString();
  }

  // OpenWebUI has no HTTP route for marking one chat read; the web client emits
  // this Socket.IO event, which updates last_read_at server-side.
  async markChatRead(chatId: string, timeoutMs = 2000): Promise<void> {
    const token = this.socketAuthToken();
    if (!token) {
      return;
    }

    const { promise, resolve } = Promise.withResolvers<void>();
    let socket: WebSocket | undefined;
    let settled = false;
    const finish = () => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      socket?.close();
      resolve();
    };
    const timer = setTimeout(finish, timeoutMs);

    try {
      socket = new WebSocket(this.socketIoUrl());
    } catch {
      finish();
      return promise;
    }

    socket.addEventListener('message', (event) => {
      if (typeof event.data !== 'string') {
        return;
      }
      const packet = event.data;
      if (packet.startsWith('0')) {
        socket?.send(`40${JSON.stringify({ token })}`);
      } else if (packet.startsWith('40')) {
        socket?.send(
          `42${JSON.stringify([
            'events:chat',
            { chat_id: chatId, data: { type: 'last_read_at' } },
          ])}`,
        );
      } else if (packet === '2') {
        socket?.send('3');
      } else if (packet.startsWith('42')) {
        if (packet.includes(chatId)) {
          finish();
        }
      } else if (packet.startsWith('44')) {
        finish();
      }
    });
    socket.addEventListener('close', finish);
    socket.addEventListener('error', finish);

    return promise;
  }

  async createChat(
    chat: ChatObject,
    options: { folder_id?: string | null; variables?: Record<string, unknown> | null } = {},
  ): Promise<ChatResponse> {
    return this.request('/api/v1/chats/new', {
      method: 'POST',
      body: {
        chat,
        folder_id: options.folder_id ?? null,
        variables: options.variables ?? null,
      },
    });
  }

  async updateChat(chatId: string, chat: ChatObject): Promise<ChatResponse> {
    return this.request(`/api/v1/chats/${encodeURIComponent(chatId)}`, {
      method: 'POST',
      body: { chat },
    });
  }

  async deleteChat(chatId: string): Promise<boolean> {
    return this.request(`/api/v1/chats/${encodeURIComponent(chatId)}`, {
      method: 'DELETE',
    });
  }

  async togglePinChat(chatId: string): Promise<ChatResponse> {
    return this.request(`/api/v1/chats/${encodeURIComponent(chatId)}/pin`, {
      method: 'POST',
    });
  }

  async toggleArchiveChat(chatId: string): Promise<ChatResponse> {
    return this.request(`/api/v1/chats/${encodeURIComponent(chatId)}/archive`, {
      method: 'POST',
    });
  }

  async forkChat(chatId: string, messageId?: string): Promise<ChatResponse> {
    return this.request(`/api/v1/chats/${encodeURIComponent(chatId)}/fork`, {
      method: 'POST',
      body: messageId ? { message_id: messageId } : {},
    });
  }

  async cloneChat(chatId: string, title?: string): Promise<ChatResponse> {
    return this.request(`/api/v1/chats/${encodeURIComponent(chatId)}/clone`, {
      method: 'POST',
      body: title ? { title } : {},
    });
  }

  async moveChatToFolder(chatId: string, folderId: string | null): Promise<ChatResponse> {
    return this.request(`/api/v1/chats/${encodeURIComponent(chatId)}/folder`, {
      method: 'POST',
      body: { folder_id: folderId },
    });
  }

  async getChatTags(chatId: string): Promise<TagItem[]> {
    return this.request(`/api/v1/chats/${encodeURIComponent(chatId)}/tags`);
  }

  async addChatTag(chatId: string, name: string): Promise<TagItem[]> {
    return this.request(`/api/v1/chats/${encodeURIComponent(chatId)}/tags`, {
      method: 'POST',
      body: { name },
    });
  }

  async deleteChatTag(chatId: string, name: string): Promise<TagItem[]> {
    return this.request(`/api/v1/chats/${encodeURIComponent(chatId)}/tags`, {
      method: 'DELETE',
      body: { name },
    });
  }

  async exportAllChats(): Promise<ChatResponse[]> {
    return this.request('/api/v1/chats/all/db');
  }

  // Folders
  async listFolders(): Promise<FolderItem[]> {
    return this.request('/api/v1/folders/');
  }

  async getFolder(folderId: string): Promise<FolderItem> {
    return this.request(`/api/v1/folders/${encodeURIComponent(folderId)}`);
  }

  async createFolder(name: string, parentId?: string | null): Promise<FolderItem> {
    return this.request('/api/v1/folders/', {
      method: 'POST',
      body: { name, ...(parentId ? { parent_id: parentId } : {}) },
    });
  }

  async renameFolder(folderId: string, name: string): Promise<FolderItem> {
    return this.request(`/api/v1/folders/${encodeURIComponent(folderId)}/update`, {
      method: 'POST',
      body: { name },
    });
  }

  async setFolderExpanded(folderId: string, isExpanded: boolean): Promise<FolderItem> {
    return this.request(`/api/v1/folders/${encodeURIComponent(folderId)}/update/expanded`, {
      method: 'POST',
      body: { is_expanded: isExpanded },
    });
  }

  async deleteFolder(folderId: string): Promise<boolean> {
    return this.request(`/api/v1/folders/${encodeURIComponent(folderId)}`, {
      method: 'DELETE',
    });
  }

  // Prompts
  async listPrompts(): Promise<PromptItem[]> {
    return this.request('/api/v1/prompts/');
  }

  async createPrompt(input: {
    command: string;
    title: string;
    content: string;
  }): Promise<PromptItem> {
    return this.request('/api/v1/prompts/create', {
      method: 'POST',
      body: {
        command: input.command.startsWith('/') ? input.command : `/${input.command}`,
        title: input.title,
        content: input.content,
      },
    });
  }

  // Files & RAG
  async listFiles(): Promise<FileItem[]> {
    const res = await this.request<FileItem[] | { items?: FileItem[] }>('/api/v1/files/');
    return Array.isArray(res) ? res : (res.items ?? []);
  }

  async uploadFile(
    filePath: string,
    options: { process?: boolean; processInBackground?: boolean } = {},
  ): Promise<FileItem> {
    const absPath = path.resolve(filePath);
    const bytes = await fs.readFile(absPath);
    const filename = path.basename(absPath);
    const form = new FormData();
    form.append('file', new Blob([bytes]), filename);

    const qs = new URLSearchParams({
      process: String(options.process ?? true),
      process_in_background: String(options.processInBackground ?? true),
    });

    return this.request(`/api/v1/files/?${qs.toString()}`, {
      method: 'POST',
      rawBody: form,
      omitJsonContentType: true,
    });
  }

  async getFileProcessStatus(fileId: string): Promise<FileProcessStatus> {
    return this.request(`/api/v1/files/${encodeURIComponent(fileId)}/process/status`);
  }

  async waitForFileProcessed(
    fileId: string,
    options: { timeoutMs?: number; intervalMs?: number } = {},
  ): Promise<FileProcessStatus> {
    const timeoutMs = options.timeoutMs ?? 120_000;
    const intervalMs = options.intervalMs ?? 1_000;
    const deadline = Date.now() + timeoutMs;

    while (Date.now() < deadline) {
      const status = await this.getFileProcessStatus(fileId);
      if (status.status === 'completed') {
        return status;
      }
      if (status.status === 'failed') {
        throw new Error(status.error || `File "${fileId}" processing failed.`);
      }
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
    }

    throw new Error(`Timed out waiting for file "${fileId}" processing.`);
  }

  async getFileContent(fileId: string): Promise<string> {
    return this.request(`/api/v1/files/${encodeURIComponent(fileId)}/content`, {
      omitJsonContentType: true,
    });
  }

  async deleteFile(fileId: string): Promise<unknown> {
    return this.request(`/api/v1/files/${encodeURIComponent(fileId)}`, {
      method: 'DELETE',
    });
  }

  // Knowledge Bases
  async listKnowledge(): Promise<KnowledgeItem[]> {
    const res = await this.request<KnowledgeItem[] | { items?: KnowledgeItem[] }>(
      '/api/v1/knowledge/',
    );
    return Array.isArray(res) ? res : (res.items ?? []);
  }

  async getKnowledge(knowledgeId: string): Promise<KnowledgeItem> {
    return this.request(`/api/v1/knowledge/${encodeURIComponent(knowledgeId)}`);
  }

  async createKnowledge(name: string, description = ''): Promise<KnowledgeItem> {
    return this.request('/api/v1/knowledge/create', {
      method: 'POST',
      body: { name, description },
    });
  }

  async addFileToKnowledge(knowledgeId: string, fileId: string): Promise<KnowledgeItem> {
    return this.request(`/api/v1/knowledge/${encodeURIComponent(knowledgeId)}/file/add`, {
      method: 'POST',
      body: { file_id: fileId },
    });
  }

  async removeFileFromKnowledge(
    knowledgeId: string,
    fileId: string,
  ): Promise<KnowledgeItem> {
    return this.request(`/api/v1/knowledge/${encodeURIComponent(knowledgeId)}/file/remove`, {
      method: 'POST',
      body: { file_id: fileId },
    });
  }

  async deleteKnowledge(knowledgeId: string): Promise<boolean> {
    return this.request(`/api/v1/knowledge/${encodeURIComponent(knowledgeId)}/delete`, {
      method: 'DELETE',
    });
  }

  // Memories
  async listMemories(): Promise<MemoryItem[]> {
    return this.request('/api/v1/memories/');
  }

  async addMemory(content: string): Promise<MemoryItem> {
    return this.request('/api/v1/memories/add', {
      method: 'POST',
      body: { content },
    });
  }

  async updateMemory(memoryId: string, content: string): Promise<MemoryItem> {
    return this.request(`/api/v1/memories/${encodeURIComponent(memoryId)}/update`, {
      method: 'POST',
      body: { content },
    });
  }

  async deleteMemory(memoryId: string): Promise<boolean> {
    return this.request(`/api/v1/memories/${encodeURIComponent(memoryId)}`, {
      method: 'DELETE',
    });
  }

  async queryMemories(content: string, k = 5): Promise<unknown> {
    return this.request('/api/v1/memories/query', {
      method: 'POST',
      body: { content, k },
    });
  }

  // Tools
  async listTools(): Promise<ToolItem[]> {
    const res = await this.request<ToolItem[] | { items?: ToolItem[]; data?: ToolItem[] }>(
      '/api/v1/tools/',
    );
    if (Array.isArray(res)) {
      return res;
    }
    return res.items ?? res.data ?? [];
  }
}
