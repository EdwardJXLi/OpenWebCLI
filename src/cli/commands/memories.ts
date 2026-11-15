import { Command } from 'commander';
import { createClientFromOptions, type GlobalCliOptions } from '../context.js';

export function registerMemoriesCommand(program: Command): void {
  const memories = program
    .command('memories')
    .description('Manage OpenWebUI user memories');

  memories
    .command('list')
    .description('List stored memories')
    .option('--json', 'Output JSON')
    .action(async (opts: { json?: boolean }, cmd: Command) => {
      const { client } = await createClientFromOptions(cmd.optsWithGlobals<GlobalCliOptions>());
      const list = await client.listMemories();
      if (opts.json) {
        process.stdout.write(`${JSON.stringify(list, null, 2)}\n`);
        return;
      }
      if (list.length === 0) {
        process.stdout.write('No memories found.\n');
        return;
      }
      for (const m of list) {
        process.stdout.write(`${m.id}\t${m.content}\n`);
      }
    });

  memories
    .command('add <content>')
    .description('Add a new memory')
    .action(async (content: string, _opts: unknown, cmd: Command) => {
      const { client } = await createClientFromOptions(cmd.optsWithGlobals<GlobalCliOptions>());
      const created = await client.addMemory(content);
      process.stdout.write(`Added memory ${created.id}\n`);
    });

  memories
    .command('update <memoryId> <content>')
    .description('Update an existing memory')
    .action(async (memoryId: string, content: string, _opts: unknown, cmd: Command) => {
      const { client } = await createClientFromOptions(cmd.optsWithGlobals<GlobalCliOptions>());
      await client.updateMemory(memoryId, content);
      process.stdout.write(`Updated memory ${memoryId}\n`);
    });

  memories
    .command('delete <memoryId>')
    .description('Delete a memory')
    .action(async (memoryId: string, _opts: unknown, cmd: Command) => {
      const { client } = await createClientFromOptions(cmd.optsWithGlobals<GlobalCliOptions>());
      await client.deleteMemory(memoryId);
      process.stdout.write(`Deleted memory ${memoryId}\n`);
    });

  memories
    .command('query <text>')
    .description('Semantic search across memories')
    .option('-k, --top-k <n>', 'Number of results', parseInt, 5)
    .option('--json', 'Output JSON')
    .action(async (text: string, opts: { topK: number; json?: boolean }, cmd: Command) => {
      const { client } = await createClientFromOptions(cmd.optsWithGlobals<GlobalCliOptions>());
      const res = await client.queryMemories(text, opts.topK);
      process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
    });
}
