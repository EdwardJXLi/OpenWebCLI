#!/usr/bin/env node
import { PassThrough } from 'node:stream';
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
import { extractSgrMouseEvents, mouseEmitter } from './tui/utils/mouse.js';

function createMouseFilteredStdin(): {
  stdin: NodeJS.ReadStream;
  cleanup: () => void;
} {
  if (!process.stdin.isTTY) {
    return { stdin: process.stdin, cleanup: () => {} };
  }

  const proxy = new PassThrough() as unknown as NodeJS.ReadStream;
  Object.defineProperty(proxy, 'isTTY', { value: true, configurable: true });
  proxy.setRawMode = (mode: boolean) => {
    process.stdin.setRawMode?.(mode);
    return proxy;
  };
  proxy.ref = () => {
    process.stdin.ref();
    return proxy;
  };
  proxy.unref = () => {
    process.stdin.unref();
    return proxy;
  };

  let pendingMouse = '';
  const onData = (chunk: Buffer | string) => {
    const raw = pendingMouse + (typeof chunk === 'string' ? chunk : chunk.toString('utf8'));
    pendingMouse = '';

    // Hold trailing incomplete SGR mouse sequence if split across reads
    const incompleteMatch = raw.match(/\x1b\[<[\d;]*$/);
    let toProcess = raw;
    if (incompleteMatch && incompleteMatch.index !== undefined) {
      pendingMouse = incompleteMatch[0];
      toProcess = raw.slice(0, incompleteMatch.index);
    }

    const { passthrough, events } = extractSgrMouseEvents(toProcess);
    for (const evt of events) {
      mouseEmitter.emit('mouse', evt);
    }
    if (passthrough.length > 0) {
      (proxy as unknown as PassThrough).write(passthrough);
    }
  };

  const onEnd = () => {
    (proxy as unknown as PassThrough).end();
  };

  process.stdin.on('data', onData);
  process.stdin.on('end', onEnd);

  return {
    stdin: proxy,
    cleanup: () => {
      process.stdin.removeListener('data', onData);
      process.stdin.removeListener('end', onEnd);
    },
  };
}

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
  .option('-T, --temporary', 'Start the TUI in temporary chat mode')
  .action(
    async (
      opts: GlobalCliOptions & { chat?: string; model?: string; temporary?: boolean },
    ) => {
    const connection = await resolveConnection({
      profile: opts.profile,
      url: opts.url,
      token: opts.token,
    });

    const { stdin, cleanup } = createMouseFilteredStdin();

    if (process.stdin.isTTY) {
      process.stdin.setRawMode?.(true);
    }

    if (process.stdout.isTTY) {
      process.stdout.write('\r\x1b[?1000h\x1b[?1003h\x1b[?1006h');
    }

    try {
      const instance = render(
        <Root
          initialConnection={connection}
          initialChatId={opts.chat}
          initialModelId={opts.model}
          initialTemporary={opts.temporary}
          initialProfile={opts.profile}
          initialUrl={opts.url}
        />,
        {
          stdin,
          alternateScreen: true,
          incrementalRendering: true,
          exitOnCtrlC: false,
          kittyKeyboard: {
            mode: 'auto',
            flags: ['disambiguateEscapeCodes', 'reportAlternateKeys'],
          },
        },
      );

      await instance.waitUntilExit();
    } finally {
      cleanup();
      if (process.stdin.isTTY) {
        process.stdin.setRawMode?.(false);
      }
      if (process.stdout.isTTY) {
        process.stdout.write('\x1b[?1006l\x1b[?1003l\x1b[?1000l');
      }
    }
  });

program
  .command('help [command]')
  .description('Display help for a command')
  .action((commandName?: string) => {
    if (!commandName) {
      program.outputHelp();
      return;
    }
    const target = program.commands.find(
      (cmd) => cmd.name() === commandName || cmd.aliases().includes(commandName),
    );
    if (!target) {
      process.stderr.write(`error: unknown command '${commandName}'\n`);
      process.exitCode = 1;
      return;
    }
    target.outputHelp();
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
