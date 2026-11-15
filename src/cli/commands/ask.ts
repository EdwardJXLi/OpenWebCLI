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

      const models = await client.listModels();
      const modelId =
        opts.model ??
        connection.defaultModel ??
        models[0]?.id;
      if (!modelId) {
        throw new Error('No models available on the OpenWebUI server.');
      }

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

      const features: ChatFeatures = {};
      if (opts.webSearch) {
        features.web_search = true;
      }
      if (opts.codeInterpreter) {
        features.code_interpreter = true;
      }

      const shouldPersist = Boolean(opts.chat || opts.save);
      const needsServerLoop = Boolean(
        shouldPersist ||
          (opts.tool && opts.tool.length > 0) ||
          opts.webSearch ||
          opts.codeInterpreter ||
          attachments.length > 0,
      );

      let chatId = opts.chat;
      let chatObj = chatId
        ? normalizeChatObject((await client.getChat(chatId)).chat)
        : createEmptyChat({
            title: prompt.slice(0, 60),
            model: modelId,
            system: opts.system ?? connection.defaultSystemPrompt,
            params,
            files: attachments,
          });

      const modelMeta = models.find((m) => m.id === modelId);
      const terminalId =
        typeof modelMeta?.info?.meta?.terminalId === 'string'
          ? modelMeta.info.meta.terminalId
          : undefined;

      const appended = appendUserAndAssistant(chatObj, prompt, modelId, {
        modelName: modelMeta?.name ?? modelId,
        files: attachments,
      });
      chatObj = appended.chat;
      const userNode = chatObj.history.messages[appended.userMessageId]!;

      const completionMessages = toCompletionMessages(
        getActiveBranch(chatObj),
        opts.system ?? chatObj.system ?? connection.defaultSystemPrompt,
      );

      let content = '';
      let reasoning = '';
      let usage: Record<string, number> | undefined;
      let sources: unknown[] | undefined;

      if (needsServerLoop) {
        const isTempChat = !shouldPersist;
        if (!chatId) {
          const created = await client.createChat(chatObj);
          chatId = created.id;
        }

        let printedLen = 0;
        const result = await client.runPersistedChatCompletion(
          {
            model: modelId,
            messages: completionMessages,
            chat_id: chatId,
            id: appended.assistantMessageId,
            user_message: userNode,
            session_id: `owcli-${crypto.randomUUID()}`,
            params: Object.keys(params).length > 0 ? params : undefined,
            features: Object.keys(features).length > 0 ? features : undefined,
            files: attachments.length > 0 ? attachments : undefined,
            tool_ids: opts.tool,
            terminal_id: terminalId,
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
      } else {
        for await (const evt of client.streamChatCompletion({
          model: modelId,
          messages: completionMessages,
          params: Object.keys(params).length > 0 ? params : undefined,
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
