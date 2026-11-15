import { Command } from 'commander';
import { createClientFromOptions, type GlobalCliOptions } from '../context.js';

export function registerModelsCommand(program: Command): void {
  const models = program.command('models').description('Inspect available OpenWebUI models');

  models
    .command('list')
    .description('List available models')
    .option('--json', 'Output JSON')
    .action(async (opts: { json?: boolean }, cmd: Command) => {
      const { client } = await createClientFromOptions(cmd.optsWithGlobals<GlobalCliOptions>());
      const list = await client.listModels();

      if (opts.json) {
        process.stdout.write(`${JSON.stringify(list, null, 2)}\n`);
        return;
      }

      if (list.length === 0) {
        process.stdout.write('No models available.\n');
        return;
      }

      for (const m of list) {
        const owner = m.owned_by ?? 'unknown';
        const desc = m.info?.meta?.description ? ` - ${m.info.meta.description}` : '';
        process.stdout.write(`${m.id}\t(${owner})${desc}\n`);
      }
    });

  models
    .command('show <modelId>')
    .description('Show metadata and parameters for a model')
    .option('--json', 'Output JSON')
    .action(async (modelId: string, opts: { json?: boolean }, cmd: Command) => {
      const { client } = await createClientFromOptions(cmd.optsWithGlobals<GlobalCliOptions>());
      const list = await client.listModels();
      const found = list.find((m) => m.id === modelId || m.name === modelId);
      if (!found) {
        throw new Error(`Model "${modelId}" not found.`);
      }

      if (opts.json) {
        process.stdout.write(`${JSON.stringify(found, null, 2)}\n`);
        return;
      }

      process.stdout.write(`ID:    ${found.id}\n`);
      process.stdout.write(`Name:  ${found.name}\n`);
      process.stdout.write(`Owner: ${found.owned_by ?? 'unknown'}\n`);
      if (found.info?.meta?.description) {
        process.stdout.write(`Desc:  ${found.info.meta.description}\n`);
      }
      if (found.info?.params) {
        process.stdout.write(`Params: ${JSON.stringify(found.info.params)}\n`);
      }
    });
}
