#!/usr/bin/env node
import { Command } from 'commander';
import React from 'react';
import { render, Text, Box } from 'ink';
import { registerAskCommand } from './cli/commands/ask.js';
import { registerAuthCommand, registerLogoutCommand } from './cli/commands/auth.js';
import { registerChatsCommand } from './cli/commands/chats.js';
import { registerFilesCommand, registerKnowledgeCommand } from './cli/commands/files.js';
import { registerMemoriesCommand } from './cli/commands/memories.js';
import { registerModelsCommand } from './cli/commands/models.js';

const program = new Command();

program
  .name('owcli')
  .description('Terminal client for OpenWebUI')
  .version('0.1.0')
  .option('-p, --profile <name>', 'Connection profile name')
  .option('-u, --url <url>', 'OpenWebUI server URL override')
  .option('--token <token>', 'API key or JWT token override')
  .action(() => {
    render(
      <Box flexDirection="column" padding={1}>
        <Text bold color="cyan">
          owcli
        </Text>
        <Text>TUI shell coming in next commit. Run `owcli --help` for available commands.</Text>
      </Box>,
    );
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
