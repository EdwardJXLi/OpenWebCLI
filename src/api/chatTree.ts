import crypto from 'node:crypto';
import type {
  ChatAttachment,
  ChatCompletionMessage,
  ChatMessageNode,
  ChatObject,
  ChatParams,
  FileItem,
  OutputContentPart,
  OutputItem,
} from './types.js';

export function createId(): string {
  return crypto.randomUUID();
}

export function unixSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

export function createEmptyChat(options: {
  id?: string;
  title?: string;
  model?: string;
  system?: string;
  params?: ChatParams;
  files?: ChatAttachment[];
} = {}): ChatObject {
  return {
    ...(options.id ? { id: options.id } : {}),
    title: options.title ?? 'New Chat',
    models: options.model ? [options.model] : [],
    ...(options.system ? { system: options.system } : {}),
    params: options.params ?? {},
    files: options.files ?? [],
    tags: [],
    messages: [],
    history: {
      currentId: null,
      messages: {},
    },
    timestamp: Date.now(),
  };
}

export function normalizeChatObject(raw: Partial<ChatObject> | undefined): ChatObject {
  const base: ChatObject = {
    ...(raw?.id ? { id: raw.id } : {}),
    title: raw?.title ?? 'New Chat',
    models: Array.isArray(raw?.models) ? [...raw.models] : [],
    ...(raw?.system !== undefined ? { system: raw.system } : {}),
    params: raw?.params ? { ...raw.params } : {},
    files: Array.isArray(raw?.files) ? [...raw.files] : [],
    tags: Array.isArray(raw?.tags) ? [...raw.tags] : [],
    timestamp: raw?.timestamp ?? Date.now(),
    messages: Array.isArray(raw?.messages) ? [...raw.messages] : [],
    history: {
      currentId: raw?.history?.currentId ?? null,
      messages: raw?.history?.messages ? { ...raw.history.messages } : {},
    },
  };

  if (
    Object.keys(base.history.messages).length === 0 &&
    Array.isArray(base.messages) &&
    base.messages.length > 0
  ) {
    let parentId: string | null = null;
    for (const msg of base.messages) {
      const id = msg.id || createId();
      const node: ChatMessageNode = {
        ...msg,
        id,
        parentId,
        childrenIds: [],
        timestamp: msg.timestamp ?? unixSeconds(),
      };
      const existingParent = parentId ? base.history.messages[parentId] : undefined;
      if (parentId && existingParent) {
        base.history.messages[parentId] = {
          ...existingParent,
          childrenIds: [...existingParent.childrenIds, id],
        };
      }
      base.history.messages[id] = node;
      parentId = id;
    }
    base.history.currentId = parentId;
  }

  base.messages = getActiveBranch(base);
  return base;
}

export function getActiveBranch(chat: ChatObject): ChatMessageNode[] {
  const map = chat.history?.messages;
  if (!map || Object.keys(map).length === 0) {
    return Array.isArray(chat.messages) ? [...chat.messages] : [];
  }

  let cursorId = chat.history.currentId;
  if (!cursorId || !map[cursorId]) {
    const leaves = Object.values(map).filter((m) => m.childrenIds.length === 0);
    cursorId = leaves[leaves.length - 1]?.id ?? null;
  }

  const branch: ChatMessageNode[] = [];
  const visited = new Set<string>();

  while (cursorId && !visited.has(cursorId)) {
    const node = map[cursorId];
    if (!node) {
      break;
    }
    visited.add(cursorId);
    branch.push(node);
    cursorId = node.parentId ?? null;
  }

  branch.reverse();
  return branch;
}

export function getSiblingsInfo(
  chat: ChatObject,
  messageId: string,
): { siblings: string[]; index: number; total: number } {
  const map = chat.history.messages;
  const target = map[messageId];
  if (!target) {
    return { siblings: [], index: 0, total: 0 };
  }

  let siblings: string[];
  if (target.parentId && map[target.parentId]) {
    siblings = map[target.parentId]!.childrenIds;
  } else {
    siblings = Object.values(map)
      .filter((node) => node.parentId === null)
      .sort((a, b) => (a.timestamp ?? 0) - (b.timestamp ?? 0))
      .map((node) => node.id);
  }

  const idx = siblings.indexOf(messageId);
  return {
    siblings,
    index: idx === -1 ? 0 : idx,
    total: siblings.length,
  };
}

function findLeafFromNode(
  messages: Record<string, ChatMessageNode>,
  startId: string,
): string {
  let curr = startId;
  const visited = new Set<string>();
  while (messages[curr] && !visited.has(curr)) {
    visited.add(curr);
    const children = messages[curr]!.childrenIds;
    if (!children || children.length === 0) {
      break;
    }
    curr = children[children.length - 1]!;
  }
  return curr;
}

export function switchBranch(
  chat: ChatObject,
  messageId: string,
  direction: 'prev' | 'next' | number,
): ChatObject {
  const { siblings, index, total } = getSiblingsInfo(chat, messageId);
  if (total <= 1) {
    return chat;
  }

  let nextIdx: number;
  if (direction === 'prev') {
    nextIdx = Math.max(0, index - 1);
  } else if (direction === 'next') {
    nextIdx = Math.min(total - 1, index + 1);
  } else {
    nextIdx = Math.max(0, Math.min(total - 1, direction));
  }

  const chosenId = siblings[nextIdx];
  if (!chosenId || chosenId === messageId) {
    return chat;
  }

  const newCurrentId = findLeafFromNode(chat.history.messages, chosenId);
  const updated: ChatObject = {
    ...chat,
    history: {
      ...chat.history,
      currentId: newCurrentId,
    },
  };
  updated.messages = getActiveBranch(updated);
  return updated;
}

export function appendUserAndAssistant(
  chat: ChatObject,
  userContent: string,
  modelId: string,
  options: {
    modelName?: string;
    files?: ChatAttachment[];
    userMessageId?: string;
    assistantMessageId?: string;
  } = {},
): {
  chat: ChatObject;
  userMessageId: string;
  assistantMessageId: string;
} {
  const normalized = normalizeChatObject(chat);
  const messages = { ...normalized.history.messages };
  const parentId = normalized.history.currentId;
  const now = unixSeconds();

  const userMessageId = options.userMessageId ?? createId();
  const assistantMessageId = options.assistantMessageId ?? createId();

  if (parentId && messages[parentId]) {
    const parent = messages[parentId]!;
    messages[parentId] = {
      ...parent,
      childrenIds: [...parent.childrenIds, userMessageId],
    };
  }

  const userNode: ChatMessageNode = {
    id: userMessageId,
    parentId,
    childrenIds: [assistantMessageId],
    role: 'user',
    content: userContent,
    timestamp: now,
    models: [modelId],
    ...(options.files && options.files.length > 0 ? { files: options.files } : {}),
  };

  const assistantNode: ChatMessageNode = {
    id: assistantMessageId,
    parentId: userMessageId,
    childrenIds: [],
    role: 'assistant',
    content: '',
    timestamp: now + 1,
    model: modelId,
    modelName: options.modelName ?? modelId,
    modelIdx: 0,
    done: false,
  };

  messages[userMessageId] = userNode;
  messages[assistantMessageId] = assistantNode;

  const nextChat: ChatObject = {
    ...normalized,
    models: normalized.models && normalized.models.length > 0 ? normalized.models : [modelId],
    history: {
      currentId: assistantMessageId,
      messages,
    },
  };
  nextChat.messages = getActiveBranch(nextChat);

  return {
    chat: nextChat,
    userMessageId,
    assistantMessageId,
  };
}

export function updateMessageNode(
  chat: ChatObject,
  messageId: string,
  patch: Partial<ChatMessageNode>,
): ChatObject {
  const existing = chat.history.messages[messageId];
  if (!existing) {
    return chat;
  }

  const nextMessages = {
    ...chat.history.messages,
    [messageId]: {
      ...existing,
      ...patch,
      id: existing.id,
      parentId: existing.parentId,
      childrenIds: patch.childrenIds ?? existing.childrenIds,
    },
  };

  const nextChat: ChatObject = {
    ...chat,
    history: {
      ...chat.history,
      messages: nextMessages,
    },
  };
  nextChat.messages = getActiveBranch(nextChat);
  return nextChat;
}

export function createEditedUserBranch(
  chat: ChatObject,
  targetUserMessageId: string,
  newContent: string,
  modelId: string,
  options: { modelName?: string } = {},
): {
  chat: ChatObject;
  userMessageId: string;
  assistantMessageId: string;
} {
  const normalized = normalizeChatObject(chat);
  const target = normalized.history.messages[targetUserMessageId];
  if (!target || target.role !== 'user') {
    throw new Error(`User message "${targetUserMessageId}" not found.`);
  }

  const messages = { ...normalized.history.messages };
  const parentId = target.parentId;
  const now = unixSeconds();
  const userMessageId = createId();
  const assistantMessageId = createId();

  if (parentId && messages[parentId]) {
    const parent = messages[parentId]!;
    messages[parentId] = {
      ...parent,
      childrenIds: [...parent.childrenIds, userMessageId],
    };
  }

  messages[userMessageId] = {
    id: userMessageId,
    parentId,
    childrenIds: [assistantMessageId],
    role: 'user',
    content: newContent,
    timestamp: now,
    models: [modelId],
    ...(target.files && target.files.length > 0 ? { files: target.files } : {}),
  };

  messages[assistantMessageId] = {
    id: assistantMessageId,
    parentId: userMessageId,
    childrenIds: [],
    role: 'assistant',
    content: '',
    timestamp: now + 1,
    model: modelId,
    modelName: options.modelName ?? modelId,
    modelIdx: 0,
    done: false,
  };

  const nextChat: ChatObject = {
    ...normalized,
    history: {
      currentId: assistantMessageId,
      messages,
    },
  };
  nextChat.messages = getActiveBranch(nextChat);

  return {
    chat: nextChat,
    userMessageId,
    assistantMessageId,
  };
}

export function createRegenerateBranch(
  chat: ChatObject,
  assistantMessageId: string,
  modelId: string,
  options: { modelName?: string } = {},
): {
  chat: ChatObject;
  assistantMessageId: string;
} {
  const normalized = normalizeChatObject(chat);
  const target = normalized.history.messages[assistantMessageId];
  if (!target || target.role !== 'assistant' || !target.parentId) {
    throw new Error(`Assistant message "${assistantMessageId}" cannot be regenerated.`);
  }

  const parentUser = normalized.history.messages[target.parentId];
  if (!parentUser) {
    throw new Error('Parent user message not found.');
  }

  const newAssistantId = createId();
  const now = unixSeconds();
  const messages = {
    ...normalized.history.messages,
    [parentUser.id]: {
      ...parentUser,
      childrenIds: [...parentUser.childrenIds, newAssistantId],
    },
    [newAssistantId]: {
      id: newAssistantId,
      parentId: parentUser.id,
      childrenIds: [],
      role: 'assistant' as const,
      content: '',
      timestamp: now,
      model: modelId,
      modelName: options.modelName ?? modelId,
      modelIdx: 0,
      done: false,
    },
  };

  const nextChat: ChatObject = {
    ...normalized,
    history: {
      currentId: newAssistantId,
      messages,
    },
  };
  nextChat.messages = getActiveBranch(nextChat);

  return {
    chat: nextChat,
    assistantMessageId: newAssistantId,
  };
}

function findOutputItemIndex(
  output: OutputItem[],
  event: Record<string, unknown>,
  fallbackType?: string,
): number {
  const itemId = typeof event.item_id === 'string' ? event.item_id : undefined;
  if (itemId) {
    const byId = output.findIndex((item) => item?.id === itemId);
    if (byId !== -1) {
      return byId;
    }
  }

  const outputIndex = typeof event.output_index === 'number' ? event.output_index : undefined;
  if (
    outputIndex !== undefined &&
    outputIndex >= 0 &&
    outputIndex < output.length &&
    (!fallbackType || output[outputIndex]?.type === fallbackType)
  ) {
    return outputIndex;
  }

  if (fallbackType) {
    for (let i = output.length - 1; i >= 0; i--) {
      if (output[i]?.type === fallbackType) {
        return i;
      }
    }
  }

  return -1;
}

function ensureContentPart(
  parts: OutputContentPart[] | undefined,
  index: number,
  defaultType: string,
): OutputContentPart[] {
  const next = Array.isArray(parts) ? parts.map((p) => ({ ...p })) : [];
  while (next.length <= index) {
    next.push({ type: defaultType, text: '' });
  }
  if (!next[index]) {
    next[index] = { type: defaultType, text: '' };
  }
  return next;
}

export function applyResponseStreamEvent(
  currentOutput: OutputItem[] | undefined,
  event: Record<string, unknown>,
): OutputItem[] {
  const eventType = typeof event.type === 'string' ? event.type : '';
  const output = Array.isArray(currentOutput)
    ? currentOutput.map((item) => ({ ...item }))
    : [];

  if (
    eventType === 'response.completed' ||
    eventType === 'response.done' ||
    eventType === 'response.incomplete'
  ) {
    const response =
      event.response && typeof event.response === 'object'
        ? (event.response as Record<string, unknown>)
        : undefined;
    if (response && Array.isArray(response.output)) {
      return (response.output as OutputItem[]).map((item) => ({ ...item }));
    }
    return output;
  }

  if (eventType === 'response.output_item.added' || eventType === 'response.output_item.done') {
    const item =
      event.item && typeof event.item === 'object'
        ? ({ ...(event.item as OutputItem) } as OutputItem)
        : undefined;
    if (!item) {
      return output;
    }
    const existingIdx = item.id
      ? output.findIndex((existing) => existing?.id === item.id)
      : typeof event.output_index === 'number' &&
          event.output_index >= 0 &&
          event.output_index < output.length
        ? event.output_index
        : -1;
    if (existingIdx !== -1) {
      output[existingIdx] = { ...output[existingIdx], ...item };
    } else {
      output.push(item);
    }
    return output;
  }

  if (eventType === 'response.content_part.added' || eventType === 'response.content_part.done') {
    const part =
      event.part && typeof event.part === 'object'
        ? ({ ...(event.part as OutputContentPart) } as OutputContentPart)
        : undefined;
    if (!part) {
      return output;
    }
    let idx = findOutputItemIndex(output, event, 'message');
    if (idx === -1) {
      output.push({
        type: 'message',
        role: 'assistant',
        ...(typeof event.item_id === 'string' ? { id: event.item_id } : {}),
        content: [],
      });
      idx = output.length - 1;
    }
    const target = { ...output[idx]! };
    const contentIndex =
      typeof event.content_index === 'number' && event.content_index >= 0
        ? event.content_index
        : Array.isArray(target.content)
          ? target.content.length
          : 0;
    const parts = ensureContentPart(target.content, contentIndex, part.type ?? 'output_text');
    parts[contentIndex] = { ...parts[contentIndex], ...part };
    target.content = parts;
    output[idx] = target;
    return output;
  }

  if (eventType === 'response.output_text.delta' || eventType === 'response.output_text.done') {
    let idx = findOutputItemIndex(output, event, 'message');
    if (idx === -1) {
      output.push({
        type: 'message',
        role: 'assistant',
        ...(typeof event.item_id === 'string' ? { id: event.item_id } : {}),
        content: [],
      });
      idx = output.length - 1;
    }
    const target = { ...output[idx]! };
    const contentIndex =
      typeof event.content_index === 'number' && event.content_index >= 0
        ? event.content_index
        : 0;
    const parts = ensureContentPart(target.content, contentIndex, 'output_text');
    const prevText = typeof parts[contentIndex]?.text === 'string' ? parts[contentIndex]!.text : '';
    if (eventType === 'response.output_text.delta') {
      const delta = typeof event.delta === 'string' ? event.delta : '';
      parts[contentIndex] = { ...parts[contentIndex], type: 'output_text', text: prevText + delta };
    } else if (typeof event.text === 'string') {
      parts[contentIndex] = { ...parts[contentIndex], type: 'output_text', text: event.text };
    }
    target.content = parts;
    output[idx] = target;
    return output;
  }

  if (
    eventType === 'response.reasoning_summary_part.added' ||
    eventType === 'response.reasoning_summary_part.done'
  ) {
    const part =
      event.part && typeof event.part === 'object'
        ? ({ ...(event.part as OutputContentPart) } as OutputContentPart)
        : undefined;
    if (!part) {
      return output;
    }
    let idx = findOutputItemIndex(output, event, 'reasoning');
    if (idx === -1) {
      output.push({
        type: 'reasoning',
        ...(typeof event.item_id === 'string' ? { id: event.item_id } : {}),
        summary: [],
      });
      idx = output.length - 1;
    }
    const target = { ...output[idx]! };
    const summaryIndex =
      typeof event.summary_index === 'number' && event.summary_index >= 0
        ? event.summary_index
        : Array.isArray(target.summary)
          ? target.summary.length
          : 0;
    const existingSummary = Array.isArray(target.summary) ? target.summary : [];
    const parts = ensureContentPart(existingSummary, summaryIndex, part.type ?? 'summary_text');
    parts[summaryIndex] = { ...parts[summaryIndex], ...part };
    target.summary = parts;
    output[idx] = target;
    return output;
  }

  if (
    eventType === 'response.reasoning_summary_text.delta' ||
    eventType === 'response.reasoning_summary_text.done'
  ) {
    let idx = findOutputItemIndex(output, event, 'reasoning');
    if (idx === -1) {
      output.push({
        type: 'reasoning',
        ...(typeof event.item_id === 'string' ? { id: event.item_id } : {}),
        summary: [],
      });
      idx = output.length - 1;
    }
    const target = { ...output[idx]! };
    const summaryIndex =
      typeof event.summary_index === 'number' && event.summary_index >= 0
        ? event.summary_index
        : 0;
    const existingSummary = Array.isArray(target.summary) ? target.summary : [];
    const parts = ensureContentPart(existingSummary, summaryIndex, 'summary_text');
    const prevText = typeof parts[summaryIndex]?.text === 'string' ? parts[summaryIndex]!.text : '';
    if (eventType === 'response.reasoning_summary_text.delta') {
      const delta = typeof event.delta === 'string' ? event.delta : '';
      parts[summaryIndex] = {
        ...parts[summaryIndex],
        type: 'summary_text',
        text: prevText + delta,
      };
    } else if (typeof event.text === 'string') {
      parts[summaryIndex] = {
        ...parts[summaryIndex],
        type: 'summary_text',
        text: event.text,
      };
    }
    target.summary = parts;
    output[idx] = target;
    return output;
  }

  if (
    eventType === 'response.reasoning_text.delta' ||
    eventType === 'response.reasoning_text.done' ||
    eventType === 'response.reasoning.delta'
  ) {
    let idx = findOutputItemIndex(output, event, 'reasoning');
    if (idx === -1) {
      output.push({
        type: 'reasoning',
        ...(typeof event.item_id === 'string' ? { id: event.item_id } : {}),
        content: [],
      });
      idx = output.length - 1;
    }
    const target = { ...output[idx]! };
    const contentIndex =
      typeof event.content_index === 'number' && event.content_index >= 0
        ? event.content_index
        : 0;
    const parts = ensureContentPart(target.content, contentIndex, 'reasoning_text');
    const prevText = typeof parts[contentIndex]?.text === 'string' ? parts[contentIndex]!.text : '';
    if (eventType.endsWith('.delta')) {
      const delta = typeof event.delta === 'string' ? event.delta : '';
      parts[contentIndex] = {
        ...parts[contentIndex],
        type: 'reasoning_text',
        text: prevText + delta,
      };
    } else if (typeof event.text === 'string') {
      parts[contentIndex] = {
        ...parts[contentIndex],
        type: 'reasoning_text',
        text: event.text,
      };
    }
    target.content = parts;
    output[idx] = target;
    return output;
  }

  if (
    eventType === 'response.function_call_arguments.delta' ||
    eventType === 'response.function_call_arguments.done'
  ) {
    let idx = findOutputItemIndex(output, event, 'function_call');
    if (idx === -1) {
      output.push({
        type: 'function_call',
        ...(typeof event.item_id === 'string' ? { id: event.item_id } : {}),
        arguments: '',
      });
      idx = output.length - 1;
    }
    const target = { ...output[idx]! };
    const prevArgs = typeof target.arguments === 'string' ? target.arguments : '';
    if (eventType === 'response.function_call_arguments.delta') {
      const delta = typeof event.delta === 'string' ? event.delta : '';
      target.arguments = prevArgs + delta;
    } else if (typeof event.arguments === 'string') {
      target.arguments = event.arguments;
    }
    output[idx] = target;
    return output;
  }

  if (
    eventType === 'response.code_interpreter_call_code.delta' ||
    eventType === 'response.code_interpreter_call_code.done'
  ) {
    let idx = findOutputItemIndex(output, event, 'code_interpreter_call');
    if (idx === -1) {
      output.push({
        type: 'code_interpreter_call',
        ...(typeof event.item_id === 'string' ? { id: event.item_id } : {}),
        code: '',
      });
      idx = output.length - 1;
    }
    const target = { ...output[idx]! };
    const prevCode = typeof target.code === 'string' ? target.code : '';
    if (eventType === 'response.code_interpreter_call_code.delta') {
      const delta = typeof event.delta === 'string' ? event.delta : '';
      target.code = prevCode + delta;
    } else if (typeof event.code === 'string') {
      target.code = event.code;
    }
    output[idx] = target;
    return output;
  }

  if (
    eventType === 'response.code_interpreter_call.in_progress' ||
    eventType === 'response.code_interpreter_call.interpreting' ||
    eventType === 'response.code_interpreter_call.completed'
  ) {
    const idx = findOutputItemIndex(output, event, 'code_interpreter_call');
    if (idx !== -1) {
      const status = eventType.split('.').pop();
      output[idx] = { ...output[idx], status };
    }
    return output;
  }

  return output;
}

function partsToText(parts: Array<{ type?: string; text?: unknown }> | string | undefined): string {
  if (!parts) return '';
  if (typeof parts === 'string') return parts;
  return parts
    .map((p) => {
      if (!p || p.text === undefined || p.text === null) return '';
      return typeof p.text === 'string' ? p.text : String(p.text);
    })
    .join('');
}

export function getOutputText(output?: ChatMessageNode['output']): string {
  if (!Array.isArray(output) || output.length === 0) return '';
  return output
    .filter((item) => item && item.type === 'message')
    .map((item) => partsToText(item.content))
    .filter((text) => text.trim().length > 0)
    .join('\n');
}

export function getMessageText(node: Pick<ChatMessageNode, 'content' | 'output'>): string {
  return getOutputText(node.output) || node.content || '';
}

export function isImageAttachment(attachment: ChatAttachment): boolean {
  if (attachment.type === 'image') return true;
  if (attachment.type !== 'file') return false;
  const meta = attachment.file?.meta as FileItem['meta'];
  const contentType = typeof meta?.content_type === 'string'
    ? meta.content_type.split(';', 1)[0]?.trim().toLowerCase()
    : undefined;
  if (contentType && contentType !== 'application/octet-stream') {
    return contentType.startsWith('image/');
  }
  return /\.(avif|bmp|gif|heic|heif|ico|jpe?g|png|svg|tiff?|webp)$/i.test(attachment.name ?? '');
}

export function getAttachmentKey(attachment: ChatAttachment): string {
  return `${attachment.type}:${attachment.id}`;
}

export function getChatContextAttachments(chat: ChatObject, branch = getActiveBranch(chat)): Map<string, ChatAttachment> {
  const attachments = new Map<string, ChatAttachment>();
  for (const file of chat.files ?? []) {
    if (file.type === 'collection') attachments.set(getAttachmentKey(file), file);
  }
  if (attachments.size > 0) {
    // Collections attached to messages follow their branches.
    for (const message of Object.values(chat.history.messages)) {
      if (message.role !== 'user') continue;
      for (const file of message.files ?? []) attachments.delete(getAttachmentKey(file));
    }
  }
  for (const message of branch) {
    if (message.role !== 'user') continue;
    for (const file of message.files ?? []) {
      if (!isImageAttachment(file)) attachments.set(getAttachmentKey(file), file);
    }
  }
  return attachments;
}

const PNG_SIGNATURE = Buffer.from('89504e470d0a1a0a', 'hex');

export function getImageFormat(bytes: Buffer): 'png' | 'jpeg' | 'gif' | 'webp' | undefined {
  if (bytes.subarray(0, 8).equals(PNG_SIGNATURE)) return 'png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpeg';
  const header = bytes.subarray(0, 12).toString('latin1');
  if (header.startsWith('GIF87a') || header.startsWith('GIF89a')) return 'gif';
  if (header.startsWith('RIFF') && header.slice(8) === 'WEBP') return 'webp';
  return undefined;
}

export function getMessageAttachments(message: Pick<ChatMessageNode, 'files' | 'output'>): ChatAttachment[] {
  const attachments = [...(message.files ?? [])];
  for (const [index, item] of (message.output ?? []).entries()) {
    const files = [...(item.files ?? [])];
    if (item.type === 'image_generation_call' && item.result) {
      const header = Buffer.from(item.result.slice(0, 16), 'base64');
      const format = getImageFormat(header) ?? 'png';
      files.push({
        type: 'image', id: item.id ?? `image-${index + 1}`,
        name: `image-${index + 1}.${format === 'jpeg' ? 'jpg' : format}`,
        url: `data:image/${format};base64,${item.result}`,
      });
    }
    for (const file of files) {
      if (!attachments.some((existing) => existing.type === file.type &&
          (file.url ? existing.url === file.url : existing.id === file.id))) {
        attachments.push(file);
      }
    }
  }
  return attachments;
}

export function getMessageReasoning(
  node: Pick<ChatMessageNode, 'reasoning_content' | 'output'>,
): string {
  if (node.reasoning_content) return node.reasoning_content;
  if (!Array.isArray(node.output)) return '';
  return node.output
    .filter((item) => item && item.type === 'reasoning')
    .map((item) => partsToText(item.summary) || partsToText(item.content))
    .filter((t) => t.trim().length > 0)
    .join('\n');
}

export interface ToolCallDisplay {
  name: string;
  status?: string;
  input?: string;
  output?: string;
}

function toolValueText(value: unknown): string | undefined {
  if (typeof value === 'string') {
    if (value.trim().length === 0) return undefined;
    const trimmed = value.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        return JSON.stringify(JSON.parse(trimmed), null, 2);
      } catch {
        return value;
      }
    }
    return value;
  }
  if (Array.isArray(value)) {
    const text = value
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object') {
          const record = part as Record<string, unknown>;
          if (typeof record.logs === 'string') return record.logs;
          if (typeof record.text === 'string') return record.text;
        }
        return '';
      })
      .filter((part) => part.length > 0)
      .join('\n');
    if (text) return toolValueText(text);
  }
  if (value === undefined || value === null) return undefined;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

export function getMessageToolCalls(
  node: Pick<ChatMessageNode, 'output'>,
): ToolCallDisplay[] {
  if (!Array.isArray(node.output)) return [];
  const outputsByCallId = new Map<string, string>();
  const completedCallIds = new Set<string>();
  for (const item of node.output) {
    if (item?.type === 'function_call_output' && item.call_id) {
      completedCallIds.add(item.call_id);
      const text = toolValueText(item.output);
      if (text !== undefined) {
        outputsByCallId.set(item.call_id, text);
      }
    }
  }
  const calls: ToolCallDisplay[] = [];
  for (const item of node.output) {
    if (!item) continue;
    if (item.type === 'function_call') {
      const output = item.call_id ? outputsByCallId.get(item.call_id) : undefined;
      const done = item.call_id ? completedCallIds.has(item.call_id) : item.status === 'completed';
      const input = toolValueText(item.arguments);
      calls.push({
        name: item.display_label ?? item.name ?? 'tool',
        status: done ? 'completed' : item.status ?? 'running',
        ...(input !== undefined ? { input } : {}),
        ...(output !== undefined ? { output } : {}),
      });
    } else if (item.type === 'code_interpreter_call') {
      const input = toolValueText(item.code);
      const output = toolValueText(item.outputs);
      calls.push({
        name: 'code_interpreter',
        status: item.status ?? 'completed',
        ...(input !== undefined ? { input } : {}),
        ...(output !== undefined ? { output } : {}),
      });
    }
  }
  return calls;
}

export function toCompletionMessages(
  branch: ChatMessageNode[],
  systemPrompt?: string,
): ChatCompletionMessage[] {
  const out: ChatCompletionMessage[] = [];
  const trimmedSystem = systemPrompt?.trim();
  if (trimmedSystem) {
    out.push({ role: 'system', content: trimmedSystem });
  }

  for (const node of branch) {
    const text = getMessageText(node);
    if (node.role === 'assistant' && node.done === false && !text) {
      continue;
    }
    if (node.role === 'system' && trimmedSystem) {
      continue;
    }
    const images = node.role === 'user'
      ? (node.files ?? []).flatMap((file) => file.type === 'image' && file.url ? [file.url] : [])
      : [];
    out.push({
      role: node.role,
      content: images.length > 0
        ? [
            { type: 'text', text },
            ...images.map((url) => ({
              type: 'image_url' as const,
              image_url: { url },
            })),
          ]
        : text,
    });
  }

  return out;
}
