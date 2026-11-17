import fs from 'node:fs/promises';
import { Command } from 'commander';
import { getActiveBranch, getMessageText, normalizeChatObject } from '../../api/chatTree.js';
import { createClientFromOptions, type GlobalCliOptions } from '../context.js';

export function registerChatsCommand(program: Command): void {
  const chats = program.command('chats').description('Manage OpenWebUI chat sessions');

  chats
    .command('list')
    .description('List chat sessions')
    .option('--pinned', 'Show pinned chats only')
    .option('--archived', 'Show archived chats')
    .option('--search <query>', 'Search chats by text')
    .option('--page <n>', 'Page number', parseInt, 1)
    .option('--json', 'Output JSON')
    .action(
      async (
        opts: {
          pinned?: boolean;
          archived?: boolean;
          search?: string;
          page: number;
          json?: boolean;
        },
        cmd: Command,
      ) => {
        const { client } = await createClientFromOptions(cmd.optsWithGlobals<GlobalCliOptions>());
        const list = opts.search
          ? await client.searchChats(opts.search, opts.page)
          : opts.pinned
            ? await client.listPinnedChats()
            : opts.archived
              ? await client.listArchivedChats(opts.page)
              : await client.listChats(opts.page);

        if (opts.json) {
          process.stdout.write(`${JSON.stringify(list, null, 2)}\n`);
          return;
        }

        if (list.length === 0) {
          process.stdout.write('No chats found.\n');
          return;
        }

        for (const item of list) {
          const date = new Date(item.updated_at * 1000).toISOString().slice(0, 16);
          const pin = item.pinned ? '[pin] ' : '';
          process.stdout.write(`${item.id}\t${date}\t${pin}${item.title}\n`);
        }
      },
    );

  chats
    .command('show <chatId>')
    .description('Display messages in a chat')
    .option('--json', 'Output JSON')
    .action(async (chatId: string, opts: { json?: boolean }, cmd: Command) => {
      const { client } = await createClientFromOptions(cmd.optsWithGlobals<GlobalCliOptions>());
      const chatRes = await client.getChat(chatId);
      await client.markChatRead(chatId);
      if (opts.json) {
        process.stdout.write(`${JSON.stringify(chatRes, null, 2)}\n`);
        return;
      }

      const normalized = normalizeChatObject(chatRes.chat);
      const branch = getActiveBranch(normalized);
      process.stdout.write(`# ${chatRes.title} (${chatRes.id})\n\n`);
      for (const msg of branch) {
        process.stdout.write(`[${msg.role.toUpperCase()}]${msg.model ? ` (${msg.model})` : ''}\n`);
        process.stdout.write(`${getMessageText(msg)}\n\n`);
      }
    });

  chats
    .command('rename <chatId> <title>')
    .description('Rename a chat session')
    .action(async (chatId: string, title: string, _opts: unknown, cmd: Command) => {
      const { client } = await createClientFromOptions(cmd.optsWithGlobals<GlobalCliOptions>());
      const current = await client.getChat(chatId);
      const next = normalizeChatObject({ ...current.chat, title });
      await client.updateChat(chatId, next);
      process.stdout.write(`Renamed chat ${chatId} to "${title}".\n`);
    });

  chats
    .command('pin <chatId>')
    .description('Toggle pin status of a chat')
    .action(async (chatId: string, _opts: unknown, cmd: Command) => {
      const { client } = await createClientFromOptions(cmd.optsWithGlobals<GlobalCliOptions>());
      const updated = await client.togglePinChat(chatId);
      process.stdout.write(`Chat ${chatId} pinned=${Boolean(updated.pinned)}.\n`);
    });

  chats
    .command('archive <chatId>')
    .description('Toggle archive status of a chat')
    .action(async (chatId: string, _opts: unknown, cmd: Command) => {
      const { client } = await createClientFromOptions(cmd.optsWithGlobals<GlobalCliOptions>());
      const updated = await client.toggleArchiveChat(chatId);
      process.stdout.write(`Chat ${chatId} archived=${Boolean(updated.archived)}.\n`);
    });

  chats
    .command('fork <chatId> [messageId]')
    .description('Fork a chat into a new session')
    .action(async (chatId: string, messageId: string | undefined, _opts: unknown, cmd: Command) => {
      const { client } = await createClientFromOptions(cmd.optsWithGlobals<GlobalCliOptions>());
      const forked = await client.forkChat(chatId, messageId);
      process.stdout.write(`Forked into ${forked.id} ("${forked.title}").\n`);
    });

  chats
    .command('delete <chatId>')
    .description('Delete a chat session')
    .action(async (chatId: string, _opts: unknown, cmd: Command) => {
      const { client } = await createClientFromOptions(cmd.optsWithGlobals<GlobalCliOptions>());
      await client.deleteChat(chatId);
      process.stdout.write(`Deleted chat ${chatId}.\n`);
    });

  chats
    .command('export <chatId>')
    .description('Export a chat as JSON or Markdown')
    .option('--format <fmt>', 'Format: json or markdown', 'markdown')
    .option('-o, --out <file>', 'Write output to file instead of stdout')
    .action(
      async (
        chatId: string,
        opts: { format: string; out?: string },
        cmd: Command,
      ) => {
        const { client } = await createClientFromOptions(cmd.optsWithGlobals<GlobalCliOptions>());
        const chatRes = await client.getChat(chatId);

        let outputText: string;
        if (opts.format === 'json') {
          outputText = `${JSON.stringify(chatRes, null, 2)}\n`;
        } else {
          const branch = getActiveBranch(normalizeChatObject(chatRes.chat));
          const sections = [`# ${chatRes.title}\n`];
          for (const m of branch) {
            sections.push(`## ${m.role}${m.model ? ` (${m.model})` : ''}\n\n${getMessageText(m)}\n`);
          }
          outputText = sections.join('\n');
        }

        if (opts.out) {
          await fs.writeFile(opts.out, outputText, 'utf8');
          process.stdout.write(`Exported to ${opts.out}\n`);
        } else {
          process.stdout.write(outputText);
        }
      },
    );
}
