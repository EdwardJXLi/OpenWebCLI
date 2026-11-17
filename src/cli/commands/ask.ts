import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { Command, InvalidArgumentError } from 'commander';
import { parseChatParamsJson } from '../../api/chatParams.js';
import {
  appendUserAndAssistant,
  createEmptyChat,
  getActiveBranch,
  getMessageReasoning,
  getMessageText,
  isImageAttachment,
  normalizeChatObject,
  toCompletionMessages,
  updateMessageNode,
} from '../../api/chatTree.js';
import {
  buildCompletionFeatures,
  buildCompletionParams,
  buildPromptVariables,
  filterToolIds,
  isTemporaryChatAllowed,
  isTemporaryChatEnforced,
  resolveDefaultModelId,
  resolveModelDefaults,
} from '../../api/modelDefaults.js';
import type {
  ChatAttachment,
  ChatMessageNode,
  ChatParams,
  StreamEvent,
  ToolInteractionRequest,
  ToolInteractionResponse,
} from '../../api/types.js';
import {
  createClientFromOptions,
  readStdinIfPiped,
  type GlobalCliOptions,
} from '../context.js';

interface AskOptions {
  model?: string;
  system?: string;
  chat?: string;
  save?: boolean;
  temporary?: boolean;
  stream: boolean;
  file?: string[];
  knowledge?: string[];
  tool?: string[];
  webSearch?: boolean;
  codeInterpreter?: boolean;
  temperature?: number;
  maxTokens?: number;
  params?: string;
  reasoningEffort?: string;
  think?: boolean | string;
  json?: boolean;
}

function parseThinking(value: string): boolean | string {
  const normalized = value.trim().toLowerCase();
  if (normalized === 'true' || normalized === 'false') return normalized === 'true';
  if (['low', 'medium', 'high', 'max'].includes(normalized)) return normalized;
  throw new InvalidArgumentError('Expected true, false, low, medium, high, or max.');
}

async function resolveFileAttachment(
  client: Awaited<ReturnType<typeof createClientFromOptions>>['client'],
  fileArg: string,
): Promise<ChatAttachment> {
  let stat;
  try {
    stat = await fs.stat(path.resolve(fileArg));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  if (!stat) return { type: 'file', id: fileArg };
  if (!stat.isFile()) throw new Error(`"${fileArg}" is not a file.`);
  const uploaded = await client.uploadFile(fileArg);
  await client.waitForFileProcessed(uploaded.id);
  return {
    type: 'file',
    id: uploaded.id,
    name: uploaded.filename ?? path.basename(fileArg),
    file: { meta: uploaded.meta },
  };
}

async function answerToolCall(request: ToolInteractionRequest): Promise<ToolInteractionResponse> {
  if (!process.stdin.isTTY || !process.stderr.isTTY) {
    throw new Error(`Tool "${request.name}" requires ${request.kind === 'question' ? 'an answer' : 'approval'}. Run the command in a terminal or continue the saved chat in an interactive client.`);
  }
  const prompt = createInterface({ input: process.stdin, output: process.stderr });
  const controller = new AbortController();
  const abortPrompt = () => controller.abort();
  request.signal?.addEventListener('abort', abortPrompt, { once: true });
  if (request.signal?.aborted) abortPrompt();
  prompt.once('SIGINT', abortPrompt);
  prompt.once('close', abortPrompt);
  try {
    if (request.kind === 'approval') {
      process.stderr.write(`\n${request.name}\n${JSON.stringify(request.arguments, null, 2)}\n`);
      const answer = await prompt.question('Approve this tool call? [y/N]: ', { signal: controller.signal });
      return { action: /^y(es)?$/i.test(answer.trim()) ? 'approve' : 'reject' };
    }
    const answers: Record<string, unknown> = {};
    for (const question of request.questions ?? []) {
      process.stderr.write(`\n${question.question}\n`);
      question.options?.forEach((option, index) => {
        process.stderr.write(`${index + 1}. ${option.label}${option.description ? `: ${option.description}` : ''}\n`);
      });
      while (true) {
        const answer = (await prompt.question('Answer (q to cancel): ', { signal: controller.signal })).trim();
        if (answer.toLowerCase() === 'q') return { action: 'reject' };
        const optionIndex = /^\d+$/.test(answer) ? Number(answer) - 1 : -1;
        const option = question.options?.[optionIndex];
        if (option) {
          answers[question.id] = {
            type: 'option',
            option_index: optionIndex,
            label: option.label,
            description: option.description ?? '',
          };
          break;
        }
        if (answer && question.allow_other !== false) {
          answers[question.id] = { type: 'other', text: answer };
          break;
        }
        process.stderr.write('Enter one of the numbered options or q to cancel.\n');
      }
    }
    return { action: 'answer', answers };
  } finally {
    request.signal?.removeEventListener('abort', abortPrompt);
    prompt.removeListener('SIGINT', abortPrompt);
    prompt.removeListener('close', abortPrompt);
    prompt.close();
  }
}

export function registerAskCommand(program: Command): void {
  program
    .command('ask [prompt...]')
    .description('Send a prompt to OpenWebUI and print the response')
    .option('-m, --model <model>', 'Model ID')
    .option('-s, --system <prompt>', 'System prompt override')
    .option('-c, --chat <id>', 'Continue an existing persisted chat ID')
    .option('--save', 'Save conversation as a new chat in OpenWebUI')
    .option('-T, --temporary', 'Run in temporary chat mode without saving to the server')
    .option('--no-stream', 'Wait for full completion instead of streaming')
    .option('-f, --file <pathOrId...>', 'Local file path(s) to upload or existing file ID(s)')
    .option('-k, --knowledge <id...>', 'Knowledge collection ID(s) to attach for RAG')
    .option('-t, --tool <id...>', 'Server-side tool ID(s) to enable')
    .option('--web-search', 'Enable OpenWebUI web search')
    .option('--code-interpreter', 'Enable OpenWebUI code interpreter')
    .option('--temperature <number>', 'Sampling temperature', parseFloat)
    .option('--max-tokens <number>', 'Maximum completion tokens', parseInt)
    .option('--params <json>', 'Model parameter overrides as a JSON object')
    .option('--reasoning-effort <level>', 'Reasoning effort supported by the model')
    .option('--think <value>', 'Ollama thinking: true, false, low, medium, high, or max', parseThinking)
    .option('--json', 'Output JSON summary')
    .action(async (promptParts: string[], opts: AskOptions, cmd: Command) => {
      opts = cmd.optsWithGlobals<AskOptions>();
      const paramOverrides = opts.params !== undefined ? parseChatParamsJson(opts.params) : {};
      const globals = cmd.optsWithGlobals<GlobalCliOptions>();
      const { client, connection } = await createClientFromOptions(globals);

      const piped = await readStdinIfPiped();
      const argPrompt = promptParts.join(' ').trim();
      const prompt = [argPrompt, piped].filter(Boolean).join('\n\n').trim();
      if (!prompt) {
        throw new Error('Provide a prompt argument or pipe text via stdin.');
      }

      const [models, userSettings, serverConfig, sessionUser, tools, existingChat] =
        await Promise.all([
          client.listModels(),
          client.getUserSettings().catch(() => null),
          client.getConfig().catch(() => null),
          client.getSessionUser(),
          client.listTools().catch(() => null),
          opts.chat ? client.getChat(opts.chat) : Promise.resolve(null),
        ]);

      const tempAllowed = isTemporaryChatAllowed(sessionUser);
      const tempEnforced = isTemporaryChatEnforced(sessionUser);
      if (opts.temporary && opts.save) {
        throw new Error('Cannot combine --temporary with --save.');
      }
      if (opts.temporary && opts.chat) {
        throw new Error('Cannot combine --temporary with --chat.');
      }
      if (opts.temporary && !tempAllowed) {
        throw new Error('Temporary chats are disabled by server permissions.');
      }
      if (opts.save && tempEnforced) {
        throw new Error('Cannot save chats when temporary chats are enforced by server policy.');
      }
      if (existingChat) {
        void client.markChatRead(existingChat.id);
      }
      const existingChatObj = existingChat ? normalizeChatObject(existingChat.chat) : null;
      const existingFolder =
        !opts.model && !existingChatObj?.models?.[0] && existingChat?.folder_id
          ? await client.getFolder(existingChat.folder_id).catch(() => null)
          : null;
      const modelId = resolveDefaultModelId({
        explicitModelId: opts.model ?? existingChatObj?.models?.[0],
        folder: existingFolder,
        userSettings,
        serverConfig,
        models,
        fallbackModelId: connection.defaultModel,
      });
      if (!modelId) {
        throw new Error('No models available on the OpenWebUI server.');
      }

      const modelMeta = models.find((m) => m.id === modelId);
      const defaults = resolveModelDefaults({
        model: modelMeta,
        serverConfig,
        userSettings,
        user: sessionUser,
        tools: tools ?? undefined,
      });

      const newAttachments: ChatAttachment[] = [];
      for (const f of opts.file ?? []) {
        newAttachments.push(await resolveFileAttachment(client, f));
      }
      for (const k of opts.knowledge ?? []) {
        newAttachments.push({ type: 'collection', id: k });
      }

      const attachments = Array.from(new Map([
        ...(existingChatObj?.files ?? []).filter((attachment) => !isImageAttachment(attachment)),
        ...(existingChatObj ? getActiveBranch(existingChatObj).flatMap((node) => node.files ?? []) : [])
          .filter((attachment) => !isImageAttachment(attachment)),
        ...newAttachments,
      ].map((attachment) => [`${attachment.type}:${attachment.id}`, attachment])).values());

      const params: ChatParams = { ...existingChatObj?.params, ...paramOverrides };
      if (opts.temperature !== undefined && !Number.isNaN(opts.temperature)) {
        params.temperature = opts.temperature;
      }
      if (opts.maxTokens !== undefined && !Number.isNaN(opts.maxTokens)) {
        params.max_tokens = opts.maxTokens;
      }
      if (opts.reasoningEffort !== undefined) {
        params.reasoning_effort = opts.reasoningEffort;
      }
      if (opts.think !== undefined) {
        params.think = opts.think;
      }
      const mergedParams = buildCompletionParams(params, userSettings, modelMeta);

      const mergedFeatures = buildCompletionFeatures(
        {
          ...defaults.features,
          ...(opts.webSearch ? { web_search: true } : {}),
          ...(opts.codeInterpreter ? { code_interpreter: true } : {}),
        },
        modelMeta,
        {
          serverConfig,
          user: sessionUser,
          terminalId: defaults.terminalId,
        },
      );
      const mergedToolIds = filterToolIds(
        Array.from(new Set([...defaults.toolIds, ...(opts.tool ?? [])])),
        { serverConfig, tools: tools ?? undefined },
      );

      const shouldPersist = Boolean(opts.chat || opts.save);
      const needsServerLoop = Boolean(
        shouldPersist ||
          opts.temporary ||
          tempEnforced ||
          mergedToolIds.length > 0 ||
          mergedFeatures.web_search ||
          mergedFeatures.code_interpreter ||
          mergedFeatures.image_generation ||
          mergedFeatures.memory ||
          defaults.terminalId ||
          defaults.filterIds.length > 0 ||
          defaults.skillIds.length > 0 ||
          attachments.length > 0,
      );

      let chatId = opts.chat;
      let chatObj = existingChatObj
        ? existingChatObj
        : createEmptyChat({
            title: prompt.slice(0, 60),
            model: modelId,
            system: opts.system ?? userSettings?.ui?.system ?? connection.defaultSystemPrompt,
            params: mergedParams,
            files: attachments,
          });

      chatObj = {
        ...chatObj,
        models: [modelId],
        files: attachments,
        params: mergedParams,
        system: opts.system ?? chatObj.system,
      };
      const appended = appendUserAndAssistant(chatObj, prompt, modelId, {
        modelName: modelMeta?.name ?? modelId,
        files: newAttachments,
      });
      chatObj = appended.chat;
      const userNode = chatObj.history.messages[appended.userMessageId]!;
      const completionMessages = toCompletionMessages(
        getActiveBranch(chatObj),
        opts.system ?? chatObj.system ?? userSettings?.ui?.system ?? connection.defaultSystemPrompt,
      );

      let content = '';
      let reasoning = '';
      let usage: Record<string, number> | undefined;
      let sources: unknown[] | undefined;
      let printedLen = 0;
      const printText = (text: string) => {
        if (opts.stream && !opts.json && text.length > printedLen) {
          process.stdout.write(text.slice(printedLen));
          printedLen = text.length;
        }
      };
      const handleStreamEvent = (event: StreamEvent) => {
        switch (event.type) {
          case 'delta':
            content += event.content;
            printText(content);
            break;
          case 'reasoning':
            reasoning += event.content;
            break;
          case 'sources':
            sources = event.sources;
            break;
          case 'usage':
            usage = event.usage as Record<string, number>;
            break;
          case 'error':
            throw new Error(event.message);
        }
      };
      const readNode = (node: Pick<ChatMessageNode, 'content' | 'output' | 'error' | 'reasoning_content' | 'sources' | 'usage'>) => {
        if (node.error) {
          throw new Error(typeof node.error === 'object' ? node.error.content : 'Generation failed on the server.');
        }
        content = getMessageText(node);
        reasoning = getMessageReasoning(node);
        sources = node.sources;
        usage = node.usage as Record<string, number> | undefined;
        printText(content);
      };
      const controller = new AbortController();
      let transientChatId: string | undefined;
      let completionError: unknown;
      let stopRequest: Promise<unknown> | undefined;
      const stopTasks = () => {
        if (chatId) stopRequest ??= client.stopChatTasks(chatId).catch(() => {});
        return stopRequest;
      };
      const interrupt = () => {
        controller.abort();
        void stopTasks();
      };
      process.once('SIGINT', interrupt);
      const payload = {
        model: modelId,
        messages: completionMessages,
        id: appended.assistantMessageId,
        user_message: userNode,
        model_item: modelMeta,
        params: mergedParams,
        features: mergedFeatures,
        files: attachments.length > 0 ? attachments : undefined,
        tool_ids: mergedToolIds.length > 0 ? mergedToolIds : undefined,
        filter_ids: defaults.filterIds.length > 0 ? defaults.filterIds : undefined,
        skill_ids: defaults.skillIds.length > 0 ? defaults.skillIds : undefined,
        terminal_id: defaults.terminalId,
        variables: buildPromptVariables(sessionUser),
      };
      try {
        if (!needsServerLoop) {
          for await (const event of client.streamChatCompletion(payload, controller.signal)) handleStreamEvent(event);
        } else if (!shouldPersist && tempAllowed) {
          const result = await client.runTemporaryChatCompletion(payload, {
            signal: controller.signal,
            onToolCall: answerToolCall,
            onNodeUpdate: (node) => {
              printText(getMessageText({ content: node.content ?? '', output: node.output }));
            },
            onStreamEvent: handleStreamEvent,
          });
          if (result.mode === 'socket') readNode({ ...result.node, content: result.node.content ?? '' });
        } else {
          if (!chatId) {
            const created = await client.createChat(chatObj);
            chatId = created.id;
            if (!shouldPersist) transientChatId = chatId;
          }
          const result = await client.runPersistedChatCompletion({
            ...payload,
            chat_id: chatId,
            session_id: `owcli-${crypto.randomUUID()}`,
            background_tasks: !opts.chat && shouldPersist ? { title_generation: true } : undefined,
          }, {
            signal: controller.signal,
            onToolCall: answerToolCall,
            onChatUpdate: (updated) => {
              const node = updated.chat?.history?.messages?.[appended.assistantMessageId];
              if (node) readNode(node);
            },
            onStreamEvent: handleStreamEvent,
          });
          if (result.mode === 'persisted') {
            const node = result.chat.chat?.history?.messages?.[appended.assistantMessageId];
            if (!node || node.done === false) throw new Error('The assistant response did not complete.');
            readNode(node);
          } else if (shouldPersist) {
            chatObj = updateMessageNode(chatObj, appended.assistantMessageId, {
              content,
              reasoning_content: reasoning || undefined,
              sources: sources as never,
              usage,
              done: true,
            });
            await client.updateChat(chatId, chatObj);
          }
        }
        if (opts.stream && !opts.json) process.stdout.write('\n');
      } catch (error) {
        completionError = error;
        controller.abort();
        await stopTasks();
        throw error;
      } finally {
        process.removeListener('SIGINT', interrupt);
        if (transientChatId) {
          await stopTasks();
          try {
            await client.deleteChat(transientChatId);
          } catch (error) {
            const detail = error instanceof Error ? error.message : String(error);
            const original = completionError instanceof Error ? `${completionError.message} ` : '';
            throw new Error(`${original}Could not delete transient chat "${transientChatId}": ${detail}`);
          }
          chatId = undefined;
        }
      }

      if (chatId) {
        await client.markChatRead(chatId);
      }

      if (opts.json) {
        process.stdout.write(
          `${JSON.stringify(
            {
              chat_id: chatId ?? null,
              model: modelId,
              content,
              reasoning: reasoning || undefined,
              sources,
              usage,
            },
            null,
            2,
          )}\n`,
        );
      } else if (!opts.stream) {
        process.stdout.write(`${content}\n`);
      }
    });
}
