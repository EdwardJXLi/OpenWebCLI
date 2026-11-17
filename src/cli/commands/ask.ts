import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Command } from 'commander';
import {
  appendUserAndAssistant,
  createEmptyChat,
  getActiveBranch,
  getMessageReasoning,
  getMessageText,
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
import type { ChatAttachment, ChatFeatures, ChatParams } from '../../api/types.js';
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
  json?: boolean;
}

async function resolveFileAttachment(
  client: Awaited<ReturnType<typeof createClientFromOptions>>['client'],
  fileArg: string,
): Promise<ChatAttachment> {
  try {
    const stat = await fs.stat(path.resolve(fileArg));
    if (stat.isFile()) {
      const uploaded = await client.uploadFile(fileArg);
      await client.waitForFileProcessed(uploaded.id);
      return {
        type: 'file',
        id: uploaded.id,
        name: uploaded.filename ?? path.basename(fileArg),
      };
    }
  } catch {
    // Treat as existing server file ID
  }
  return {
    type: 'file',
    id: fileArg,
  };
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
    .option('--json', 'Output JSON summary')
    .action(async (promptParts: string[], opts: AskOptions, cmd: Command) => {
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
          client.getSessionUser().catch(() => null),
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

      const attachments: ChatAttachment[] = [];
      for (const f of opts.file ?? []) {
        attachments.push(await resolveFileAttachment(client, f));
      }
      for (const k of opts.knowledge ?? []) {
        attachments.push({ type: 'collection', id: k });
      }

      const params: ChatParams = {};
      if (opts.temperature !== undefined && !Number.isNaN(opts.temperature)) {
        params.temperature = opts.temperature;
      }
      if (opts.maxTokens !== undefined && !Number.isNaN(opts.maxTokens)) {
        params.max_tokens = opts.maxTokens;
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

      const appended = appendUserAndAssistant(chatObj, prompt, modelId, {
        modelName: modelMeta?.name ?? modelId,
        files: attachments,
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

      if (needsServerLoop) {
        const useTemporary = !shouldPersist && tempAllowed;
        let printedLen = 0;

        if (useTemporary) {
          const result = await client.runTemporaryChatCompletion(
            {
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
            },
            {
              onNodeUpdate: (node) => {
                const text = getMessageText({
                  content: node.content ?? '',
                  output: node.output,
                });
                if (opts.stream && !opts.json && text.length > printedLen) {
                  process.stdout.write(text.slice(printedLen));
                  printedLen = text.length;
                }
              },
              onStreamEvent: (evt) => {
                if (evt.type === 'delta') {
                  content += evt.content;
                  if (opts.stream && !opts.json) {
                    process.stdout.write(evt.content);
                  }
                } else if (evt.type === 'reasoning') {
                  reasoning += evt.content;
                } else if (evt.type === 'sources') {
                  sources = evt.sources;
                } else if (evt.type === 'usage') {
                  usage = evt.usage as Record<string, number>;
                } else if (evt.type === 'error') {
                  throw new Error(evt.message);
                }
              },
            },
          );

          if (result.mode === 'socket') {
            if (result.node.error && typeof result.node.error === 'object') {
              throw new Error(result.node.error.content);
            }
            content = getMessageText({
              content: result.node.content ?? '',
              output: result.node.output,
            });
            reasoning = getMessageReasoning({
              reasoning_content: result.node.reasoning_content,
              output: result.node.output,
            });
            sources = result.node.sources;
            usage = result.node.usage as Record<string, number> | undefined;
            if (opts.stream && !opts.json && content.length > printedLen) {
              process.stdout.write(content.slice(printedLen));
            }
          }
          if (opts.stream && !opts.json) {
            process.stdout.write('\n');
          }
        } else {
          const isTempChat = !shouldPersist;
          if (!chatId) {
            const created = await client.createChat(chatObj);
            chatId = created.id;
          }

          const result = await client.runPersistedChatCompletion(
            {
              model: modelId,
              messages: completionMessages,
              chat_id: chatId,
              id: appended.assistantMessageId,
              user_message: userNode,
              model_item: modelMeta,
              session_id: `owcli-${crypto.randomUUID()}`,
              params: mergedParams,
              features: mergedFeatures,
              files: attachments.length > 0 ? attachments : undefined,
              tool_ids: mergedToolIds.length > 0 ? mergedToolIds : undefined,
              filter_ids: defaults.filterIds.length > 0 ? defaults.filterIds : undefined,
              skill_ids: defaults.skillIds.length > 0 ? defaults.skillIds : undefined,
              terminal_id: defaults.terminalId,
              variables: buildPromptVariables(sessionUser),
              background_tasks: !opts.chat && shouldPersist ? { title_generation: true } : undefined,
            },
            {
              onChatUpdate: (updated) => {
                const node = updated.chat?.history?.messages?.[appended.assistantMessageId];
                if (!node) return;
                const text = getMessageText(node);
                if (opts.stream && !opts.json && text.length > printedLen) {
                  process.stdout.write(text.slice(printedLen));
                  printedLen = text.length;
                }
              },
              onStreamEvent: (evt) => {
                if (evt.type === 'delta') {
                  content += evt.content;
                  if (opts.stream && !opts.json) {
                    process.stdout.write(evt.content);
                  }
                } else if (evt.type === 'reasoning') {
                  reasoning += evt.content;
                } else if (evt.type === 'sources') {
                  sources = evt.sources;
                } else if (evt.type === 'usage') {
                  usage = evt.usage as Record<string, number>;
                } else if (evt.type === 'error') {
                  throw new Error(evt.message);
                }
              },
            },
          );

          if (result.mode === 'persisted') {
            const msgNode = result.chat.chat?.history?.messages?.[appended.assistantMessageId];
            if (msgNode) {
              content = getMessageText(msgNode);
              reasoning = getMessageReasoning(msgNode);
              sources = msgNode.sources;
              usage = msgNode.usage as Record<string, number> | undefined;
              if (opts.stream && !opts.json && content.length > printedLen) {
                process.stdout.write(content.slice(printedLen));
              }
            }
            if (opts.stream && !opts.json) {
              process.stdout.write('\n');
            }
          } else {
            if (opts.stream && !opts.json) {
              process.stdout.write('\n');
            }
            if (shouldPersist) {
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

          if (isTempChat && chatId) {
            await client.deleteChat(chatId).catch(() => {});
            chatId = undefined;
          }
        }
      } else {
        for await (const evt of client.streamChatCompletion({
          model: modelId,
          messages: completionMessages,
          model_item: modelMeta,
          params: mergedParams,
          variables: buildPromptVariables(sessionUser),
        })) {
          if (evt.type === 'delta') {
            content += evt.content;
            if (opts.stream && !opts.json) {
              process.stdout.write(evt.content);
            }
          } else if (evt.type === 'reasoning') {
            reasoning += evt.content;
          } else if (evt.type === 'sources') {
            sources = evt.sources;
          } else if (evt.type === 'usage') {
            usage = evt.usage as Record<string, number>;
          } else if (evt.type === 'error') {
            throw new Error(evt.message);
          }
        }
        if (opts.stream && !opts.json) {
          process.stdout.write('\n');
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
