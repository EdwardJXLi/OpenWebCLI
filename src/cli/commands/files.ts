import { Command } from 'commander';
import { createClientFromOptions, type GlobalCliOptions } from '../context.js';

export function registerFilesCommand(program: Command): void {
  const files = program.command('files').description('Upload and manage OpenWebUI files');

  files
    .command('list')
    .description('List uploaded files')
    .option('--json', 'Output JSON')
    .action(async (opts: { json?: boolean }, cmd: Command) => {
      const { client } = await createClientFromOptions(cmd.optsWithGlobals<GlobalCliOptions>());
      const list = await client.listFiles();
      if (opts.json) {
        process.stdout.write(`${JSON.stringify(list, null, 2)}\n`);
        return;
      }
      if (list.length === 0) {
        process.stdout.write('No files uploaded.\n');
        return;
      }
      for (const f of list) {
        const name = f.filename ?? f.meta?.name ?? '(unnamed)';
        process.stdout.write(`${f.id}\t${name}\n`);
      }
    });

  files
    .command('upload <filePath>')
    .description('Upload a local file to OpenWebUI')
    .option('--wait', 'Wait for background extraction and embedding to finish')
    .option('--json', 'Output JSON')
    .action(async (filePath: string, opts: { wait?: boolean; json?: boolean }, cmd: Command) => {
      const { client } = await createClientFromOptions(cmd.optsWithGlobals<GlobalCliOptions>());
      const uploaded = await client.uploadFile(filePath);
      if (opts.wait) {
        await client.waitForFileProcessed(uploaded.id);
      }
      if (opts.json) {
        process.stdout.write(`${JSON.stringify(uploaded, null, 2)}\n`);
        return;
      }
      process.stdout.write(`Uploaded ${uploaded.filename ?? filePath} (id: ${uploaded.id})\n`);
    });

  files
    .command('delete <fileId>')
    .description('Delete an uploaded file')
    .action(async (fileId: string, _opts: unknown, cmd: Command) => {
      const { client } = await createClientFromOptions(cmd.optsWithGlobals<GlobalCliOptions>());
      await client.deleteFile(fileId);
      process.stdout.write(`Deleted file ${fileId}.\n`);
    });
}

export function registerKnowledgeCommand(program: Command): void {
  const knowledge = program
    .command('knowledge')
    .description('Manage OpenWebUI knowledge bases for RAG');

  knowledge
    .command('list')
    .description('List knowledge bases')
    .option('--json', 'Output JSON')
    .action(async (opts: { json?: boolean }, cmd: Command) => {
      const { client } = await createClientFromOptions(cmd.optsWithGlobals<GlobalCliOptions>());
      const list = await client.listKnowledge();
      if (opts.json) {
        process.stdout.write(`${JSON.stringify(list, null, 2)}\n`);
        return;
      }
      if (list.length === 0) {
        process.stdout.write('No knowledge bases found.\n');
        return;
      }
      for (const k of list) {
        process.stdout.write(`${k.id}\t${k.name}${k.description ? `\t${k.description}` : ''}\n`);
      }
    });

  knowledge
    .command('show <knowledgeId>')
    .description('Show knowledge base details and attached files')
    .option('--json', 'Output JSON')
    .action(async (knowledgeId: string, opts: { json?: boolean }, cmd: Command) => {
      const { client } = await createClientFromOptions(cmd.optsWithGlobals<GlobalCliOptions>());
      const kb = await client.getKnowledge(knowledgeId);
      if (opts.json) {
        process.stdout.write(`${JSON.stringify(kb, null, 2)}\n`);
        return;
      }
      process.stdout.write(`${kb.name} (${kb.id})\n`);
      if (kb.description) {
        process.stdout.write(`${kb.description}\n`);
      }
      for (const f of kb.files ?? []) {
        process.stdout.write(`- ${f.id}\t${f.filename ?? f.meta?.name ?? ''}\n`);
      }
    });

  knowledge
    .command('create <name>')
    .description('Create a new knowledge base')
    .option('-d, --description <text>', 'Description', '')
    .action(async (name: string, opts: { description: string }, cmd: Command) => {
      const { client } = await createClientFromOptions(cmd.optsWithGlobals<GlobalCliOptions>());
      const created = await client.createKnowledge(name, opts.description);
      process.stdout.write(`Created knowledge base "${created.name}" (id: ${created.id})\n`);
    });

  knowledge
    .command('add-file <knowledgeId> <fileId>')
    .description('Add a processed file to a knowledge base')
    .action(async (knowledgeId: string, fileId: string, _opts: unknown, cmd: Command) => {
      const { client } = await createClientFromOptions(cmd.optsWithGlobals<GlobalCliOptions>());
      await client.addFileToKnowledge(knowledgeId, fileId);
      process.stdout.write(`Added file ${fileId} to knowledge base ${knowledgeId}.\n`);
    });

  knowledge
    .command('remove-file <knowledgeId> <fileId>')
    .description('Remove a file from a knowledge base')
    .action(async (knowledgeId: string, fileId: string, _opts: unknown, cmd: Command) => {
      const { client } = await createClientFromOptions(cmd.optsWithGlobals<GlobalCliOptions>());
      await client.removeFileFromKnowledge(knowledgeId, fileId);
      process.stdout.write(`Removed file ${fileId} from knowledge base ${knowledgeId}.\n`);
    });

  knowledge
    .command('delete <knowledgeId>')
    .description('Delete a knowledge base')
    .action(async (knowledgeId: string, _opts: unknown, cmd: Command) => {
      const { client } = await createClientFromOptions(cmd.optsWithGlobals<GlobalCliOptions>());
      await client.deleteKnowledge(knowledgeId);
      process.stdout.write(`Deleted knowledge base ${knowledgeId}.\n`);
    });
}
