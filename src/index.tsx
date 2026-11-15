#!/usr/bin/env node
import { Command } from 'commander';
import React from 'react';
import { render, Text, Box } from 'ink';

const program = new Command();

program
  .name('owcli')
  .description('Terminal client for OpenWebUI')
  .version('0.1.0')
  .action(() => {
    render(
      <Box flexDirection="column" padding={1}>
        <Text bold color="cyan">
          owcli
        </Text>
        <Text>OpenWebUI terminal client scaffold ready.</Text>
      </Box>,
    );
  });

await program.parseAsync(process.argv);
