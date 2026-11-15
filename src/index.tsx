#!/usr/bin/env node
import { Command } from 'commander';
import React from 'react';
import { render } from 'ink';
import { registerAskCommand } from './cli/commands/ask.js';
import { registerAuthCommand, registerLogoutCommand } from './cli/commands/auth.js';
import { registerChatsCommand } from './cli/commands/chats.js';
import { registerFilesCommand, registerKnowledgeCommand } from './cli/commands/files.js';
import { registerMemoriesCommand } from './cli/commands/memories.js';
import { registerModelsCommand } from './cli/commands/models.js';
import type { GlobalCliOptions } from './cli/context.js';
import { resolveConnection } from './config/store.js';
import { Root } from './tui/Root.js';

const program = new Command();

program
  .name('owcli')
  .description('Terminal client for OpenWebUI')
  .version('0.1.0')
  .option('-p, --profile <name>', 'Connection profile name')
  .option('-u, --url <url>', 'OpenWebUI server URL override')
  .option('--token <token>', 'API key or JWT token override')
  .option('-c, --chat <id>', 'Open a specific chat ID in the TUI')
  .option('-m, --model <model>', 'Initial model ID for the TUI')
  .action(async (opts: GlobalCliOptions & { chat?: string; model?: string }) => {
    const connection = await resolveConnection({
      profile: opts.profile,
      url: opts.url,
      token: opts.token,
    });

    if (process.stdout.isTTY) {
      process.stdout.write('\x1b[?1049h\x1b[H');
    }

    const instance = render(
      <Root
        initialConnection={connection}
        initialChatId={opts.chat}
        initialModelId={opts.model}
        initialProfile={opts.profile}
        initialUrl={opts.url}
      />,
      {
        kittyKeyboard: {
          mode: 'auto',
          flags: ['disambiguateEscapeCodes', 'reportAlternateKeys'],
        },
      },
    );

    try {
      await instance.waitUntilExit();
    } finally {
      if (process.stdout.isTTY) {
        process.stdout.write('\x1b[?1049l');
      }
    }
  });

registerAuthCommand(program);
registerLogoutCommand(program);
registerAskCommand(program);
registerModelsCommand(program);
registerChatsCommand(program);
registerFilesCommand(program);
registerKnowledgeCommand(program);
registerMemoriesCommand(program);

try {
  await program.parseAsync(process.argv);
} catch (err) {
  const message = err instanceof Error ? err.message : String(err);
  process.stderr.write(`Error: ${message}\n`);
  process.exit(1);
}
