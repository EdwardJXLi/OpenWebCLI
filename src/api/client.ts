import fs from 'node:fs/promises';
import path from 'node:path';
import { postAuth, sessionCredentials } from './auth.js';
import { applyResponseStreamEvent, getImageFormat } from './chatTree.js';
import { createTemporaryChatId, isTemporaryChatId } from './modelDefaults.js';
import { parseSseDataPayload, parseSseStream } from './sse.js';
import type {
  ChatAttachment,
  ChatCompletionRequest,
  ChatMessageNode,
  ChatObject,
  ChatResponse,
  ChatSource,
  ChatStatusEvent,
  ChatTitleIdResponse,
  FileItem,
  FileProcessStatus,
  FolderItem,
  KnowledgeFileItem,
  KnowledgeItem,
  KnowledgeMatch,
  KnowledgePage,
  MemoryItem,
  NoteItem,
  OpenWebUIModel,
  OutputItem,
  PromptItem,
  ServerConfig,
  SessionUser,
  SigninResult,
  StreamEvent,
  TagItem,
  TokenUsage,
  ToolInteractionRequest,
  ToolInteractionResponse,
  ToolQuestion,
  ToolItem,
  UserSettings,
} from './types.js';

export const KNOWLEDGE_PAGE_SIZE = 30;

function knowledgePage<T>(items: T[], total: number, page: number): KnowledgePage<T> {
  return {
    items,
    total,
    ...(items.length > 0 && page * KNOWLEDGE_PAGE_SIZE < total ? { next_page: page + 1 } : {}),
  };
}

function abortError(): Error {
  return Object.assign(new Error('Aborted'), { name: 'AbortError' });
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError();
}

function abortable<T>(operation: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return operation;
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortError());
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();
    operation.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

function waitForPoll(intervalMs: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const cleanup = () => signal?.removeEventListener('abort', onAbort);
    const timer = setTimeout(() => { cleanup(); resolve(); }, intervalMs);
    const onAbort = () => { clearTimeout(timer); cleanup(); reject(abortError()); };
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) onAbort();
  });
}

function completionEvents(json: unknown): StreamEvent[] {
  if (!json || typeof json !== 'object') {
    throw new Error('Invalid completion response.');
  }
  const events = parseSseDataPayload(JSON.stringify(json));
  if (!events.some(event => event.type === 'done' || event.type === 'error')) {
    events.push({ type: 'done' });
  }
  return events;
}

export function normalizeToolQuestions(questions: unknown, allowOther = true): ToolQuestion[] {
  if (!Array.isArray(questions) || questions.length === 0 || questions.length > 3) {
    throw new Error('The tool returned invalid questions. Expected one to three questions with unique IDs.');
  }
  const ids = new Set<string>();
  return questions.map((question) => {
    if (!question || typeof question.id !== 'string' || !question.id.trim() || ids.has(question.id) ||
        typeof question.question !== 'string' || !question.question.trim()) {
      throw new Error('The tool returned a question with a missing or duplicate ID or missing text.');
    }
    ids.add(question.id);
    if (question.options !== undefined && (!Array.isArray(question.options) || question.options.some(
      (option: unknown) => !option || typeof option !== 'object' || !('label' in option) ||
        typeof option.label !== 'string' || !option.label.trim(),
    ))) {
      throw new Error('The tool returned invalid question options.');
    }
    return {
      id: question.id,
      question: question.question,
      ...(typeof question.header === 'string' ? { header: question.header } : {}),
      ...(Array.isArray(question.options) ? { options: question.options.map((option: { label: string; description?: unknown }) => ({
        label: option.label,
        ...(typeof option.description === 'string' ? { description: option.description } : {}),
      })) } : {}),
      allow_other: typeof question.allow_other === 'boolean' ? question.allow_other : allowOther,
    };
  });
}

function toolInteraction(item: OutputItem, signal?: AbortSignal): ToolInteractionRequest {
  let args = item.arguments;
  if (typeof args === 'string') {
    try { args = JSON.parse(args); } catch { /* Preserve non-JSON tool arguments. */ }
  }
  const questions = args && typeof args === 'object' && 'questions' in args
    ? (args as { questions?: ToolQuestion[] }).questions
    : undefined;
  return {
    id: String(item.call_id || item.id),
    name: item.name ?? 'tool',
    arguments: args,
    kind: item.name === 'ask_user' ? 'question' : 'approval',
    ...(Array.isArray(questions) ? { questions } : {}),
    signal,
  };
}

async function requestToolInteraction(
  request: ToolInteractionRequest,
  callback?: (request: ToolInteractionRequest) => Promise<ToolInteractionResponse>,
): Promise<ToolInteractionResponse> {
  throwIfAborted(request.signal);
  if (!callback) {
    throw new Error(`Tool "${request.name}" requires ${request.kind === 'question' ? 'an answer' : 'approval'}. Continue this chat in an interactive client.`);
  }
  if (request.kind === 'question') {
    const args = request.arguments && typeof request.arguments === 'object'
      ? request.arguments as Record<string, unknown> : {};
    request = { ...request, questions: normalizeToolQuestions(request.questions, args.allow_other !== false) };
  }
  const result = await abortable(Promise.resolve().then(() => callback(request)), request.signal);
  throwIfAborted(request.signal);
  if (request.kind === 'question' && result.action === 'approve') {
    throw new Error('A tool question requires an answer or rejection.');
  }
  if (request.kind === 'approval' && result.action === 'answer') {
    throw new Error('A tool approval requires approval or rejection.');
  }
  if (result.action === 'answer' && !result.answers && !result.timed_out) {
    throw new Error('Tool answers must be keyed by question ID.');
  }
  return result;
}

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

export interface WebSocketLike {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(
    type: 'open' | 'message' | 'close' | 'error',
    listener: (event: { data?: unknown }) => void,
  ): void;
  removeEventListener?(
    type: 'open' | 'message' | 'close' | 'error',
    listener: (event: { data?: unknown }) => void,
  ): void;
}

export type WebSocketConstructor = new (url: string) => WebSocketLike;

export interface ClientOptions {
  url: string;
  token?: string;
  accessToken?: (rejectedToken?: string) => Promise<string>;
  headers?: Record<string, string>;
  fetchImpl?: typeof fetch;
  webSocketImpl?: WebSocketConstructor;
}

export class OpenWebUIClient {
  readonly baseUrl: string;
  private token?: string;
  private accessToken?: ClientOptions['accessToken'];
  private extraHeaders: Record<string, string>;
  private fetchImpl?: typeof fetch;
  private webSocketImpl: WebSocketConstructor;

  constructor(options: ClientOptions) {
    this.baseUrl = options.url.replace(/\/+$/, '');
    this.token = options.token;
    this.accessToken = options.accessToken;
    this.extraHeaders = options.headers ? { ...options.headers } : {};
    this.fetchImpl = options.fetchImpl;
    this.webSocketImpl =
      options.webSocketImpl ?? (globalThis.WebSocket as unknown as WebSocketConstructor);
  }

  setToken(token: string | undefined): void {
    this.token = token;
    this.accessToken = undefined;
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

  private async send(url: string, init: RequestInit & { headers: Record<string, string> }): Promise<Response> {
    const authPost = init.method === 'POST' && url.startsWith(`${this.baseUrl}/api/v1/auths/`);
    const send = this.fetchImpl ?? (authPost ? postAuth : fetch);
    if (!this.accessToken || !init.headers.Authorization) return send(url, init);

    const signal = init.signal ?? undefined;
    throwIfAborted(signal);
    const token = await abortable(this.accessToken(), signal);
    this.token = token;
    init.headers.Authorization = `Bearer ${token}`;
    const response = await send(url, init);
    // A server can expire a token before the local clock does. Never replay a write.
    if (response.status !== 401 || (init.method ?? 'GET') !== 'GET') return response;
    await response.body?.cancel();
    this.token = await abortable(this.accessToken(token), signal);
    init.headers.Authorization = `Bearer ${this.token}`;
    return send(url, init);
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
    const res = await this.send(url, {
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
      throw new ApiError(res.status, await this.extractErrorDetail(res), res.headers);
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
  async requestSession(redirectUri: string, state: string, challenge: string, signal: AbortSignal) {
    const result = await this.request<{ session_id: string }>('/api/v1/auths/sessions/requests', {
      method: 'POST',
      body: { name: 'OpenWebCLI', redirect_uri: redirectUri, state, code_challenge: challenge },
      signal,
    });
    if (!/^[a-f0-9-]{36}$/i.test(result?.session_id)) throw new Error('Invalid OpenWebUI session ID.');
    return result.session_id;
  }

  async exchangeSession(sessionId: string, code: string, redirectUri: string, verifier: string, signal: AbortSignal) {
    return sessionCredentials(await this.request('/api/v1/auths/sessions/exchange', {
      method: 'POST',
      body: { session_id: sessionId, code, redirect_uri: redirectUri, code_verifier: verifier },
      signal,
    }));
  }

  async createSession() {
    return sessionCredentials(await this.request('/api/v1/auths/sessions', {
      method: 'POST', body: { name: 'OpenWebCLI' },
    }));
  }

  async refreshSession(refreshToken: string, requestId: string) {
    return sessionCredentials(await this.request('/api/v1/auths/sessions/refresh', {
      method: 'POST', body: { refresh_token: refreshToken, request_id: requestId },
    }));
  }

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

  async verifyMfa(challengeToken: string, code: string, useBody = false): Promise<SigninResult> {
    return this.request('/api/v1/auths/mfa/verify', {
      method: 'POST',
      body: useBody ? { code, challenge_token: challengeToken } : { code },
      headers: useBody ? undefined : { Cookie: `owui_mfa_challenge=${challengeToken}` },
    });
  }

  async exchangeOAuthToken(provider: string, token: string): Promise<SigninResult> {
    return this.request(`/api/v1/auths/oauth/${encodeURIComponent(provider)}/token/exchange`, {
      method: 'POST',
      body: { token },
    });
  }

  async getSessionUser(signal?: AbortSignal): Promise<SessionUser> {
    return this.request('/api/v1/auths/', { signal });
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
    const res = await this.send(`${this.baseUrl}/api/chat/completions`, {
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
      yield* completionEvents(await res.json());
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
      onToolCall?: (request: ToolInteractionRequest) => Promise<ToolInteractionResponse>;
      pollIntervalMs?: number;
      signal?: AbortSignal;
    } = {},
  ): Promise<{ mode: 'persisted'; chat: ChatResponse } | { mode: 'sse' }> {
    const res = await this.send(`${this.baseUrl}/api/chat/completions`, {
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

    if (json && (Array.isArray(json.choices) || json.error)) {
      for (const event of completionEvents(json)) callbacks.onStreamEvent?.(event);
      if (json.error) throw new Error(String(json.error));
      return { mode: 'sse' };
    }

    // OpenWebUI Path A accepted the background task (or finished synchronously returning null).
    const pollMs = callbacks.pollIntervalMs ?? 300;
    const chatId = payload.chat_id;
    const targetMsgId = payload.id;

    if (json && json.status === true) {
      let emptyTaskChecks = 0;
      const resolvedCallIds = new Set<string>();
      while (true) {
        throwIfAborted(callbacks.signal);
        const [tasksRes, chatRes] = await Promise.all([
          this.getChatTasks(chatId, callbacks.signal),
          this.getChat(chatId, callbacks.signal),
        ]);
        throwIfAborted(callbacks.signal);
        callbacks.onChatUpdate?.(chatRes);
        const msg = chatRes.chat?.history?.messages?.[targetMsgId];
        const output = Array.isArray(msg?.output) ? msg.output : [];
        const completedCalls = new Set(output
          .filter((item) => item.type === 'function_call_output')
          .map((item) => item.call_id));
        const pendingCalls = output.filter((item) =>
          item?.type === 'function_call' &&
          (item.status === 'pending' || item.status === 'requires_approval') &&
          item.approved !== true &&
          (item.call_id || item.id) &&
          !completedCalls.has(String(item.call_id || item.id)) &&
          !resolvedCallIds.has(String(item.call_id || item.id)),
        );

        for (const call of pendingCalls) {
          const request = toolInteraction(call, callbacks.signal);
          const response = request.kind === 'approval' && payload.params?.tool_approval_mode === 'full'
            ? { action: 'approve' as const }
            : await requestToolInteraction(request, callbacks.onToolCall);
          await this.resolveToolCall(chatId, targetMsgId, {
            call_id: request.id,
            ...response,
          }, callbacks.signal);
          resolvedCallIds.add(request.id);
        }
        if (pendingCalls.length > 0) {
          emptyTaskChecks = 0;
        } else if ((tasksRes.task_ids?.length ?? 0) === 0) {
          if (msg && msg.done !== false) {
            return { mode: 'persisted', chat: chatRes };
          }
          emptyTaskChecks += 1;
          if (emptyTaskChecks >= 3) {
            throw new Error('Generation stopped before the assistant response completed. Reopen the chat to retry.');
          }
        } else {
          emptyTaskChecks = 0;
        }
        await waitForPoll(pollMs, callbacks.signal);
      }
    }

    throwIfAborted(callbacks.signal);
    const finalChat = await this.getChat(chatId, callbacks.signal);
    callbacks.onChatUpdate?.(finalChat);
    const finalMessage = finalChat.chat?.history?.messages?.[targetMsgId];
    if (!finalMessage || finalMessage.done === false) {
      throw new Error('The server did not return a completed assistant response.');
    }
    return { mode: 'persisted', chat: finalChat };
  }

  private async runStatelessSseCompletion(
    payload: ChatCompletionRequest,
    onStreamEvent?: (event: StreamEvent) => void,
    signal?: AbortSignal,
  ): Promise<{ mode: 'sse' }> {
    const {
      chat_id: _chatId,
      id: _id,
      session_id: _sessionId,
      background_tasks: _backgroundTasks,
      user_message: _userMessage,
      ...ssePayload
    } = payload;

    const res = await this.send(`${this.baseUrl}/api/chat/completions`, {
      method: 'POST',
      headers: this.buildHeaders({ Accept: 'text/event-stream, application/json' }),
      body: JSON.stringify({ ...ssePayload, stream: true }),
      signal,
    });

    if (!res.ok) {
      const detail = await this.extractErrorDetail(res);
      throw new ApiError(res.status, detail, res.headers);
    }

    const contentType = res.headers.get('content-type') ?? '';
    if (contentType.includes('application/json')) {
      for (const event of completionEvents(await res.json())) onStreamEvent?.(event);
      return { mode: 'sse' };
    }

    if (!res.body) {
      throw new ApiError(500, 'Empty response body from completion stream');
    }

    for await (const evt of parseSseStream(res.body)) {
      onStreamEvent?.(evt);
    }
    return { mode: 'sse' };
  }

  private connectSocketIo(
    token: string,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<{ socket: WebSocketLike; sid: string }> {
    if (signal?.aborted) {
      return Promise.reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
    }
    if (typeof this.webSocketImpl !== 'function') {
      return Promise.reject(new Error('WebSocket implementation unavailable'));
    }

    const { promise, resolve, reject } = Promise.withResolvers<{
      socket: WebSocketLike;
      sid: string;
    }>();

    let socket: WebSocketLike;
    try {
      socket = new this.webSocketImpl(this.socketIoUrl());
    } catch (err) {
      reject(err instanceof Error ? err : new Error(String(err)));
      return promise;
    }

    let settled = false;
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      socket.removeEventListener?.('message', onMessage);
      socket.removeEventListener?.('close', onClose);
      socket.removeEventListener?.('error', onError);
    };
    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      try {
        socket.close();
      } catch {
        // Ignore close errors
      }
      reject(err);
    };
    const onAbort = () => {
      fail(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
    };
    const timer = setTimeout(() => {
      fail(new Error('Timed out connecting to Socket.IO'));
    }, timeoutMs);
    signal?.addEventListener('abort', onAbort, { once: true });

    const onMessage = (event: { data?: unknown }) => {
      if (settled || typeof event.data !== 'string') {
        return;
      }
      const packet = event.data;
      if (packet.startsWith('0')) {
        socket.send(`40${JSON.stringify({ token })}`);
      } else if (packet === '2') {
        socket.send('3');
      } else if (packet.startsWith('40')) {
        const body = packet.slice(2).trim();
        let sid = '';
        if (body) {
          try {
            const parsed = JSON.parse(body) as { sid?: unknown };
            if (typeof parsed.sid === 'string') {
              sid = parsed.sid;
            }
          } catch {
            // Invalid handshake payload
          }
        }
        if (!sid) {
          fail(new Error('Socket.IO handshake did not return a session ID'));
          return;
        }
        settled = true;
        cleanup();
        resolve({ socket, sid });
      } else if (packet.startsWith('44')) {
        fail(new Error(`Socket.IO connection rejected: ${packet.slice(2)}`));
      }
    };
    const onClose = () => fail(new Error('Socket.IO closed during handshake'));
    const onError = () => fail(new Error('Socket.IO connection error'));

    socket.addEventListener('message', onMessage);
    socket.addEventListener('close', onClose);
    socket.addEventListener('error', onError);

    return promise;
  }

  async runTemporaryChatCompletion(
    payload: ChatCompletionRequest & { id: string },
    callbacks: {
      chatId?: string;
      onChatId?: (chatId: string) => void;
      onNodeUpdate?: (node: Partial<ChatMessageNode>) => void;
      onStreamEvent?: (event: StreamEvent) => void;
      onToolCall?: (request: ToolInteractionRequest) => Promise<ToolInteractionResponse>;
      signal?: AbortSignal;
      socketConnectTimeoutMs?: number;
    } = {},
  ): Promise<
    | { mode: 'socket'; chatId: string; node: Partial<ChatMessageNode> }
    | { mode: 'sse'; chatId?: string }
  > {
    if (callbacks.signal?.aborted) {
      throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
    }

    const token = await this.socketAuthToken(callbacks.signal);
    if (!token) {
      return this.runStatelessSseCompletion(payload, callbacks.onStreamEvent, callbacks.signal);
    }

    let connection: { socket: WebSocketLike; sid: string } | undefined;
    try {
      connection = await this.connectSocketIo(
        token,
        callbacks.socketConnectTimeoutMs ?? 4000,
        callbacks.signal,
      );
    } catch (err) {
      if ((err as Error).name === 'AbortError' || callbacks.signal?.aborted) {
        throw err;
      }
      return this.runStatelessSseCompletion(payload, callbacks.onStreamEvent, callbacks.signal);
    }

    const { socket, sid } = connection;
    const reusedExistingTempId = Boolean(callbacks.chatId && isTemporaryChatId(callbacks.chatId));
    let activeTempChatId =
      reusedExistingTempId && callbacks.chatId
        ? callbacks.chatId
        : createTemporaryChatId(sid);
    if (!reusedExistingTempId || activeTempChatId !== callbacks.chatId) {
      callbacks.onChatId?.(activeTempChatId);
    }

    const nodeState: {
      content: string;
      output?: OutputItem[];
      reasoning_content?: string;
      sources?: ChatSource[];
      statusHistory?: ChatStatusEvent[];
      files?: ChatAttachment[];
      usage?: TokenUsage;
      error?: { content: string };
      done: boolean;
    } = {
      content: '',
      done: false,
    };

    const snapshotNode = (): Partial<ChatMessageNode> => ({
      content: nodeState.content,
      ...(nodeState.output !== undefined ? { output: nodeState.output } : {}),
      ...(nodeState.reasoning_content !== undefined
        ? { reasoning_content: nodeState.reasoning_content }
        : {}),
      ...(nodeState.sources !== undefined ? { sources: nodeState.sources } : {}),
      ...(nodeState.statusHistory !== undefined
        ? { statusHistory: nodeState.statusHistory }
        : {}),
      ...(nodeState.files !== undefined ? { files: nodeState.files } : {}),
      ...(nodeState.usage !== undefined ? { usage: nodeState.usage } : {}),
      ...(nodeState.error !== undefined ? { error: nodeState.error } : {}),
      done: nodeState.done,
    });

    const { promise: completionPromise, resolve, reject } = Promise.withResolvers<void>();
    void completionPromise.catch(() => {});
    let settled = false;
    let interactionQueue = Promise.resolve();

    const cleanupSocket = () => {
      callbacks.signal?.removeEventListener('abort', onAbort);
      socket.removeEventListener?.('message', onMessage);
      socket.removeEventListener?.('close', onClose);
      socket.removeEventListener?.('error', onError);
      try {
        socket.close();
      } catch {
        // Ignore close errors
      }
    };

    const finishSuccess = () => {
      if (settled) return;
      settled = true;
      cleanupSocket();
      resolve();
    };

    const finishError = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanupSocket();
      reject(err);
    };

    const onAbort = () => {
      void this.stopChatTasks(activeTempChatId).catch(() => {});
      finishError(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
    };
    callbacks.signal?.addEventListener('abort', onAbort, { once: true });

    const onClose = () => {
      if (!settled) {
        finishError(new Error('Temporary chat socket closed before completion'));
      }
    };

    const onError = () => {
      if (!settled) {
        finishError(new Error('Temporary chat socket error'));
      }
    };

    const onMessage = (event: { data?: unknown }) => {
      if (settled || typeof event.data !== 'string') {
        return;
      }
      const packet = event.data;
      if (packet === '2') {
        socket.send('3');
        return;
      }
      if (packet.startsWith('41') || packet.startsWith('44')) {
        finishError(new Error('Temporary chat socket disconnected'));
        return;
      }
      if (!packet.startsWith('42')) {
        return;
      }

      const match = /^42(\d+)?(\[[\s\S]*\])$/.exec(packet);
      if (!match) {
        return;
      }
      const ackId = match[1];
      let args: unknown;
      try {
        args = JSON.parse(match[2]!);
      } catch {
        return;
      }
      if (!Array.isArray(args) || args.length < 2) {
        return;
      }
      const [eventName, eventPayload] = args as [
        unknown,
        {
          chat_id?: string;
          message_id?: string;
          data?: { type?: string; data?: unknown; [key: string]: unknown };
        } | null,
      ];
      if (eventName !== 'events' || !eventPayload || typeof eventPayload !== 'object') {
        return;
      }
      if (eventPayload.chat_id && eventPayload.chat_id !== activeTempChatId) {
        return;
      }
      if (eventPayload.message_id && eventPayload.message_id !== payload.id) {
        return;
      }

      const evt = eventPayload.data;
      if (!evt || typeof evt !== 'object') {
        return;
      }
      const evtType = typeof evt.type === 'string' ? evt.type : '';

      const inner =
        evt.data && typeof evt.data === 'object'
          ? (evt.data as Record<string, unknown>)
          : undefined;

      if (ackId !== undefined) {
        if (evtType === 'confirmation' && payload.params?.tool_approval_mode === 'full') {
          socket.send(`43${ackId}[true]`);
          return;
        }
        interactionQueue = interactionQueue.then(async () => {
          if (settled) return;
          if (evtType !== 'confirmation' && evtType !== 'request:user_input' && evtType !== 'input') {
            socket.send(`43${ackId}${JSON.stringify([{ error: `Unsupported terminal interaction: ${evtType}` }])}`);
            throw new Error(`Tool interaction "${evtType}" requires a browser client.`);
          }
          const call = inner?.tool_call && typeof inner.tool_call === 'object'
            ? inner.tool_call as Record<string, unknown>
            : undefined;
          const kind = evtType === 'confirmation' ? 'approval' : 'question';
          const request: ToolInteractionRequest = {
            id: String(call?.id ?? inner?.interaction_id ?? ackId),
            name: typeof call?.name === 'string' ? call.name : kind === 'question' ? 'ask_user' : 'confirmation',
            arguments: call?.arguments ?? inner ?? {},
            kind,
            ...(Array.isArray(inner?.questions) ? { questions: inner.questions as ToolQuestion[] } : {}),
            ...(evtType === 'input' ? { questions: [{
              id: 'input',
              question: String(inner?.message ?? inner?.title ?? 'Enter a value'),
            }] } : {}),
            signal: callbacks.signal,
          };
          const response = await requestToolInteraction(request, callbacks.onToolCall);
          if (settled) return;
          const ackValue = kind === 'approval'
            ? response.action === 'approve'
            : evtType === 'input'
              ? response.action === 'answer' ? response.answers?.input ?? '' : null
              : {
                  status: response.action === 'answer' && !response.timed_out ? 'answered' : 'cancelled',
                  answers: response.answers ?? {},
                  ...(response.timed_out ? { timed_out: true } : {}),
                };
          socket.send(`43${ackId}${JSON.stringify([ackValue])}`);
        }).catch((err) => finishError(err instanceof Error ? err : new Error(String(err))));
        return;
      }

      switch (evtType) {
        case 'chat:completion': {
          if (!inner) break;
          if (inner.error) {
            const errObj = inner.error;
            const message =
              typeof errObj === 'string'
                ? errObj
                : typeof errObj === 'object' && errObj !== null
                  ? String(
                      (errObj as Record<string, unknown>).message ??
                        (errObj as Record<string, unknown>).detail ??
                        'Completion error',
                    )
                  : 'Completion error';
            nodeState.error = { content: message };
            nodeState.done = true;
            callbacks.onNodeUpdate?.(snapshotNode());
            finishSuccess();
            return;
          }
          const sources = (inner.sources ?? inner.citations) as ChatSource[] | undefined;
          if (Array.isArray(sources) && sources.length > 0) {
            nodeState.sources = sources;
          }
          if (inner.usage && typeof inner.usage === 'object') {
            nodeState.usage = inner.usage as TokenUsage;
          }
          if (Array.isArray(inner.output)) {
            nodeState.output = inner.output as OutputItem[];
          }
          const choices = Array.isArray(inner.choices)
            ? (inner.choices as Array<{
                delta?: {
                  content?: string | null;
                  reasoning_content?: string | null;
                  reasoning?: string | null;
                };
                message?: {
                  content?: string | null;
                  reasoning_content?: string | null;
                };
              }>)
            : undefined;
          const choice = choices?.[0];
          if (choice) {
            const reasoningDelta =
              choice.delta?.reasoning_content ?? choice.delta?.reasoning ?? undefined;
            if (typeof reasoningDelta === 'string' && reasoningDelta.length > 0) {
              nodeState.reasoning_content =
                (nodeState.reasoning_content ?? '') + reasoningDelta;
            } else if (
              typeof choice.message?.reasoning_content === 'string' &&
              choice.message.reasoning_content.length > 0
            ) {
              nodeState.reasoning_content = choice.message.reasoning_content;
            }

            if (typeof choice.delta?.content === 'string' && choice.delta.content.length > 0) {
              nodeState.content += choice.delta.content;
            } else if (typeof choice.message?.content === 'string') {
              nodeState.content = choice.message.content;
            }
          } else if (typeof inner.content === 'string') {
            nodeState.content = inner.content;
          }

          if (inner.done === true) {
            nodeState.done = true;
          }
          callbacks.onNodeUpdate?.(snapshotNode());
          if (inner.done === true) {
            finishSuccess();
          }
          break;
        }
        case 'response:completion': {
          if (!inner) break;
          nodeState.output = applyResponseStreamEvent(nodeState.output, inner);
          const innerType = typeof inner.type === 'string' ? inner.type : '';
          if (
            innerType === 'response.completed' ||
            innerType === 'response.done' ||
            innerType === 'response.incomplete'
          ) {
            const response =
              inner.response && typeof inner.response === 'object'
                ? (inner.response as Record<string, unknown>)
                : undefined;
            if (response?.usage && typeof response.usage === 'object') {
              nodeState.usage = response.usage as TokenUsage;
            }
            nodeState.done = true;
            callbacks.onNodeUpdate?.(snapshotNode());
            finishSuccess();
            return;
          }
          if (innerType === 'response.failed' || innerType === 'error') {
            const response =
              inner.response && typeof inner.response === 'object'
                ? (inner.response as Record<string, unknown>)
                : undefined;
            const errObj = (response?.error ?? inner.error) as
              | Record<string, unknown>
              | string
              | undefined;
            const message =
              typeof errObj === 'string'
                ? errObj
                : typeof errObj === 'object' && errObj !== null
                  ? String(errObj.message ?? errObj.detail ?? 'Response failed')
                  : String(inner.message ?? 'Response failed');
            nodeState.error = { content: message };
            nodeState.done = true;
            callbacks.onNodeUpdate?.(snapshotNode());
            finishSuccess();
            return;
          }
          callbacks.onNodeUpdate?.(snapshotNode());
          break;
        }
        case 'chat:message:delta':
        case 'message': {
          const delta =
            typeof inner?.content === 'string'
              ? inner.content
              : typeof evt.content === 'string'
                ? evt.content
                : '';
          if (delta) {
            nodeState.content += delta;
            callbacks.onNodeUpdate?.(snapshotNode());
          }
          break;
        }
        case 'chat:message':
        case 'replace': {
          const full =
            typeof inner?.content === 'string'
              ? inner.content
              : typeof evt.content === 'string'
                ? evt.content
                : undefined;
          if (full !== undefined) {
            nodeState.content = full;
            callbacks.onNodeUpdate?.(snapshotNode());
          }
          break;
        }
        case 'status': {
          const status = (inner ?? evt) as ChatStatusEvent;
          nodeState.statusHistory = [...(nodeState.statusHistory ?? []), status];
          callbacks.onNodeUpdate?.(snapshotNode());
          break;
        }
        case 'source':
        case 'citation': {
          const rawSources = evt.data;
          if (Array.isArray(rawSources)) {
            nodeState.sources = [...(nodeState.sources ?? []), ...(rawSources as ChatSource[])];
          } else if (inner) {
            nodeState.sources = [...(nodeState.sources ?? []), inner as unknown as ChatSource];
          }
          callbacks.onNodeUpdate?.(snapshotNode());
          break;
        }
        case 'chat:message:files':
        case 'files': {
          const rawFiles = Array.isArray(evt.data)
            ? evt.data
            : Array.isArray(inner?.files)
              ? inner.files
              : undefined;
          if (rawFiles) {
            nodeState.files = rawFiles as ChatAttachment[];
            callbacks.onNodeUpdate?.(snapshotNode());
          }
          break;
        }
        case 'chat:message:error': {
          const errVal = inner?.error ?? evt.error;
          const message =
            typeof errVal === 'string'
              ? errVal
              : typeof errVal === 'object' && errVal !== null
                ? String(
                    (errVal as Record<string, unknown>).content ??
                      (errVal as Record<string, unknown>).message ??
                      'Chat error',
                  )
                : String(inner?.content ?? 'Chat error');
          nodeState.error = { content: message };
          nodeState.done = true;
          callbacks.onNodeUpdate?.(snapshotNode());
          finishSuccess();
          break;
        }
        case 'chat:tasks:cancel': {
          nodeState.done = true;
          callbacks.onNodeUpdate?.(snapshotNode());
          finishSuccess();
          break;
        }
        case 'chat:active': {
          if (inner?.active === false) {
            nodeState.done = true;
            callbacks.onNodeUpdate?.(snapshotNode());
            finishSuccess();
          }
          break;
        }
      }
    };

    socket.addEventListener('message', onMessage);
    socket.addEventListener('close', onClose);
    socket.addEventListener('error', onError);

    const { background_tasks: _backgroundTasks, ...basePayload } = payload;

    const sendCompletionPost = async (chatId: string) =>
      this.send(`${this.baseUrl}/api/chat/completions`, {
        method: 'POST',
        headers: this.buildHeaders({ Accept: 'application/json, text/event-stream' }),
        body: JSON.stringify({
          ...basePayload,
          chat_id: chatId,
          session_id: sid,
          stream: true,
        }),
        signal: callbacks.signal,
      });

    try {
      const post = (chatId: string) => Promise.race([
        sendCompletionPost(chatId),
        completionPromise.then(() => new Promise<Response>(() => {})),
      ]);
      let res = await post(activeTempChatId);
      if (res.status === 404 && reusedExistingTempId) {
        activeTempChatId = createTemporaryChatId(sid);
        callbacks.onChatId?.(activeTempChatId);
        res = await post(activeTempChatId);
      }

      if (!res.ok) {
        const detail = await this.extractErrorDetail(res);
        throw new ApiError(res.status, detail, res.headers);
      }

      const contentType = res.headers.get('content-type') ?? '';
      if (!contentType.includes('application/json')) {
        settled = true;
        cleanupSocket();
        if (!res.body) {
          throw new ApiError(500, 'Empty response body from completion stream');
        }
        for await (const evt of parseSseStream(res.body)) {
          callbacks.onStreamEvent?.(evt);
        }
        return { mode: 'sse', chatId: activeTempChatId };
      }

      const rawText = await res.text();
      const json = rawText ? (JSON.parse(rawText) as Record<string, unknown> | null) : null;

      if (json && (Array.isArray(json.choices) || json.error)) {
        settled = true;
        cleanupSocket();
        for (const event of completionEvents(json)) callbacks.onStreamEvent?.(event);
        if (json.error) throw new Error(String(json.error));
        return { mode: 'sse', chatId: activeTempChatId };
      }

      if (json && json.status === true) {
        await completionPromise;
        return { mode: 'socket', chatId: activeTempChatId, node: snapshotNode() };
      }

      nodeState.done = true;
      settled = true;
      cleanupSocket();
      return { mode: 'socket', chatId: activeTempChatId, node: snapshotNode() };
    } catch (err) {
      settled = true;
      cleanupSocket();
      throw err;
    }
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

  async getChatTasks(chatId: string, signal?: AbortSignal): Promise<{ task_ids?: string[] }> {
    return this.request(`/api/tasks/chat/${encodeURIComponent(chatId)}`, { signal });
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
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    return this.request(
      `/api/v1/chats/${encodeURIComponent(chatId)}/messages/${encodeURIComponent(messageId)}/resolve`,
      {
        method: 'POST',
        body: form,
        signal,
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

  async searchChats(text: string, page = 1, signal?: AbortSignal): Promise<ChatTitleIdResponse[]> {
    const qs = new URLSearchParams({ text, page: String(page) });
    return this.request(`/api/v1/chats/search?${qs.toString()}`, { signal });
  }

  async getChatSearchSnippet(chatId: string, text: string, signal?: AbortSignal): Promise<string | null> {
    const query = new URLSearchParams({ text });
    try {
      const snippet = await this.request<string | null>(
        `/api/v1/chats/${encodeURIComponent(chatId)}/search/snippet?${query}`,
        { signal },
      );
      return typeof snippet === 'string' && !/^\s*<(?:!doctype html|html)\b/i.test(snippet) ? snippet : null;
    } catch (error) {
      if (error instanceof ApiError && (error.status === 404 || error.status === 405)) return null;
      throw error;
    }
  }

  async getChat(chatId: string, signal?: AbortSignal): Promise<ChatResponse> {
    return this.request(`/api/v1/chats/${encodeURIComponent(chatId)}`, { signal });
  }

  private async socketAuthToken(signal?: AbortSignal): Promise<string | undefined> {
    if (this.accessToken) this.token = await abortable(this.accessToken(), signal);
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
    const token = await this.socketAuthToken();
    if (!token) {
      return;
    }

    const { promise, resolve } = Promise.withResolvers<void>();
    let socket: WebSocketLike | undefined;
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

    let ws: WebSocketLike;
    try {
      ws = new this.webSocketImpl(this.socketIoUrl());
      socket = ws;
    } catch {
      finish();
      return promise;
    }

    ws.addEventListener('message', (event) => {
      if (typeof event.data !== 'string') {
        return;
      }
      const packet = event.data;
      if (packet.startsWith('0')) {
        ws.send(`40${JSON.stringify({ token })}`);
      } else if (packet.startsWith('40')) {
        ws.send(
          `42${JSON.stringify([
            'events:chat',
            { chat_id: chatId, data: { type: 'last_read_at' } },
          ])}`,
        );
      } else if (packet === '2') {
        ws.send('3');
      } else if (packet.startsWith('42')) {
        if (packet.includes(chatId)) {
          finish();
        }
      } else if (packet.startsWith('44')) {
        finish();
      }
    });
    ws.addEventListener('close', finish);
    ws.addEventListener('error', finish);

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

  async updateChat(chatId: string, chat: Partial<ChatObject>): Promise<ChatResponse> {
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

  // Notes
  async searchNotes(query: string, page = 1, signal?: AbortSignal): Promise<{ items: NoteItem[]; total: number }> {
    const params = new URLSearchParams({ query, permission: 'read', page: String(page) });
    return this.request(`/api/v1/notes/search?${params}`, { signal });
  }

  async getNote(noteId: string, signal?: AbortSignal): Promise<NoteItem> {
    return this.request(`/api/v1/notes/${encodeURIComponent(noteId)}`, { signal });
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
      if (status.status === 'failed' || status.status === 'error') {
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

  async getFile(fileId: string, signal?: AbortSignal): Promise<FileItem> {
    const file = await this.request<FileItem>(`/api/v1/files/${encodeURIComponent(fileId)}`, { signal });
    if (file?.id !== fileId) throw new Error('OpenWebUI returned an invalid file response.');
    return file;
  }

  async getImageDataUrl(source: string, signal?: AbortSignal): Promise<string> {
    throwIfAborted(signal);
    const url = new URL(source, `${this.baseUrl}/`);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
      throw new Error('This image cannot be previewed.');
    }
    const maxBytes = 20 * 1024 * 1024;
    const sameOrigin = url.origin === new URL(this.baseUrl).origin;
    const response = await this.send(url.toString(), {
      headers: sameOrigin
        ? this.buildHeaders({ Accept: 'image/*' }, true)
        : { Accept: 'image/*' },
      credentials: 'omit',
      redirect: 'error',
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30_000)]) : AbortSignal.timeout(30_000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new ApiError(response.status, 'Could not load the image.', response.headers);
    }
    const contentType = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
    const isUntypedUpload = contentType === 'application/octet-stream' && sameOrigin &&
      /\/api\/v1\/files\/[^/]+\/content$/.test(url.pathname);
    if (!isUntypedUpload && !/^image\/(png|jpeg|gif|webp)$/.test(contentType ?? '')) {
      await response.body?.cancel();
      throw new Error('This image cannot be previewed.');
    }
    if (Number(response.headers.get('content-length')) > maxBytes) {
      await response.body?.cancel();
      throw new Error('Image preview exceeds 20 MiB.');
    }
    const reader = response.body?.getReader();
    if (!reader) throw new Error('This image cannot be previewed.');
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        throwIfAborted(signal);
        if (done) break;
        size += value.byteLength;
        if (size > maxBytes) throw new Error('Image preview exceeds 20 MiB.');
        chunks.push(value);
      }
    } finally {
      await reader.cancel();
      reader.releaseLock();
    }
    const bytes = Buffer.concat(chunks, size);
    const format = isUntypedUpload ? getImageFormat(bytes) : undefined;
    if (size === 0 || (isUntypedUpload && !format)) throw new Error('This image cannot be previewed.');
    return `data:${format ? `image/${format}` : contentType};base64,${bytes.toString('base64')}`;
  }

  async deleteFile(fileId: string): Promise<unknown> {
    return this.request(`/api/v1/files/${encodeURIComponent(fileId)}`, {
      method: 'DELETE',
    });
  }

  // Knowledge Bases
  async listKnowledge(): Promise<KnowledgeItem[]> {
    const res = await this.getKnowledgeList();
    return Array.isArray(res) ? res : (res.items ?? []);
  }

  async getKnowledge(knowledgeId: string, signal?: AbortSignal): Promise<KnowledgeItem> {
    return this.request(`/api/v1/knowledge/${encodeURIComponent(knowledgeId)}`, { signal });
  }

  private getKnowledgeList(page?: number, signal?: AbortSignal) {
    return this.request<KnowledgeItem[] | { items?: KnowledgeItem[]; total?: number }>(
      page === undefined ? '/api/v1/knowledge/' : `/api/v1/knowledge/?page=${page}`,
      { signal },
    );
  }

  async listKnowledgePage(page: number, signal?: AbortSignal): Promise<KnowledgePage<KnowledgeItem>> {
    const result = await this.getKnowledgeList(page, signal);
    if (Array.isArray(result)) {
      const start = (page - 1) * KNOWLEDGE_PAGE_SIZE;
      return knowledgePage(result.slice(start, start + KNOWLEDGE_PAGE_SIZE), result.length, page);
    }
    if (!Array.isArray(result?.items)) throw new Error('OpenWebUI returned an invalid knowledge list.');
    return knowledgePage(result.items, result.total ?? result.items.length, page);
  }

  async listKnowledgeFiles(
    knowledgeId: string,
    page: number,
    query?: string,
    signal?: AbortSignal,
  ): Promise<KnowledgePage<KnowledgeFileItem>> {
    const endpoint = `/api/v1/knowledge/${encodeURIComponent(knowledgeId)}`;
    try {
      const result = await this.request<{ items: KnowledgeFileItem[]; total: number } | string>(
        `${endpoint}/files?${this.knowledgeFileQuery(page, query)}`,
        { signal },
      );
      if (typeof result !== 'string') {
        if (!Array.isArray(result?.items)) throw new Error('OpenWebUI returned an invalid knowledge file list.');
        return knowledgePage(result.items, result.total, page);
      }
      if (!/^\s*<(?:!doctype html|html)\b/i.test(result)) {
        throw new Error('OpenWebUI returned an invalid knowledge file list.');
      }
    } catch (error) {
      if (!(error instanceof ApiError) || (error.status !== 404 && error.status !== 405)) throw error;
    }

    // Older servers include files in the knowledge detail response and can serve the SPA for missing routes.
    const knowledge = await this.getKnowledge(knowledgeId, signal);
    if (knowledge?.id !== knowledgeId) throw new Error('OpenWebUI returned an invalid knowledge response.');
    const files = knowledge.files ?? knowledge.data?.file_ids?.map((id) => ({ id })) ?? [];
    const term = query?.toLowerCase();
    const matches = term ? files.filter(
      (file: FileItem) => (file.filename ?? file.meta?.name ?? '').toLowerCase().includes(term),
    ) : files;
    const start = (page - 1) * KNOWLEDGE_PAGE_SIZE;
    return knowledgePage(matches.slice(start, start + KNOWLEDGE_PAGE_SIZE), matches.length, page);
  }

  async searchKnowledgeFiles(
    page: number,
    query?: string,
    signal?: AbortSignal,
  ): Promise<KnowledgePage<KnowledgeFileItem>> {
    const result = await this.request<{ items: KnowledgeFileItem[]; total: number }>(
      `/api/v1/knowledge/search/files?${this.knowledgeFileQuery(page, query)}`,
      { signal },
    );
    if (!Array.isArray(result?.items)) throw new Error('OpenWebUI returned an invalid knowledge file list.');
    return knowledgePage(result.items, result.total, page);
  }

  private knowledgeFileQuery(page: number, query?: string): URLSearchParams {
    const params = new URLSearchParams({ page: String(page) });
    if (query) params.set('query', query);
    return params;
  }

  async queryKnowledgeFiles(
    knowledgeIds: string[],
    query: string,
    count: number,
    signal?: AbortSignal,
  ): Promise<KnowledgeMatch[]> {
    const result = await this.request<{
      documents: string[][];
      metadatas?: Array<Array<{ file_id?: string; name?: string; source?: string } | null>>;
      distances?: Array<Array<number | null>>;
    }>('/api/v1/retrieval/query/collection', {
      method: 'POST',
      body: { collection_names: knowledgeIds, query, k: count },
      signal,
    });
    if (!Array.isArray(result?.documents)) throw new Error('OpenWebUI returned an invalid retrieval result.');
    return (result.documents[0] ?? []).slice(0, count).map((content, index) => {
      const metadata = result.metadatas?.[0]?.[index];
      const distance = result.distances?.[0]?.[index];
      return {
        content,
        file_id: metadata?.file_id,
        filename: metadata?.name,
        source: metadata?.source ?? metadata?.name,
        distance: distance ?? undefined,
      };
    });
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
  async listMemories(signal?: AbortSignal): Promise<MemoryItem[]> {
    return this.request('/api/v1/memories/', { signal });
  }

  async searchMemories(options: {
    query?: string;
    type: 'user' | 'context' | 'all';
    path?: string;
    memory_id?: string;
    limit: number;
  }, signal?: AbortSignal): Promise<MemoryItem[]> {
    const results = await this.request<MemoryItem[]>('/api/v1/memories/search', {
      method: 'POST',
      body: options,
      signal,
    });
    if (!Array.isArray(results)) throw new Error('OpenWebUI returned an invalid memory search response.');
    return results;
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
