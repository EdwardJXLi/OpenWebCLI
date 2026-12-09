# OpenWebCLI (`owcli`)

`owcli` is a terminal client for OpenWebUI.

## Installation

### Linux binaries

Download `owcli-linux-x64.tar.gz` or `owcli-linux-arm64.tar.gz` from the [latest release](https://github.com/EdwardJXLi/OpenWebCLI/releases/latest).

The binary includes Node.js. It requires glibc 2.28 or newer, `libatomic.so.1`, and `libstdc++.so.6`.

Use the file name for your architecture in the `tar` command.

```sh
tar -xzf owcli-linux-x64.tar.gz owcli
install -Dm755 owcli "$HOME/.local/bin/owcli"
```

Add `~/.local/bin` to your `PATH` if needed.

### Build from source

Install Node.js `22.0.0` or newer.

```sh
npm install
npm run build
npm link
```

## Configuration

Authenticate and save a connection profile to `~/.config/openwebcli/config.json`:

```sh
owcli auth login
```

Or configure the connection with environment variables:

- `OPENWEBUI_URL`: Base URL of your OpenWebUI instance.
- `OPENWEBUI_API_KEY`: API key or JWT token.
- `OWCLI_PROFILE`: Profile name to use instead of the active profile.
- `OWCLI_CONFIG_PATH`: Custom configuration file path.

### Local MCP clients

Add `owcli mcp` to your agent's stdio MCP configuration. The agent starts the process when it connects.

```json
{
  "mcpServers": {
    "openwebui": {
      "command": "owcli",
      "args": ["mcp"]
    }
  }
}
```

Set `command` to the absolute path to `owcli` if the agent cannot find it on its `PATH`.
Use `["mcp", "--profile", "work"]` to select a saved profile.
The agent can browse knowledge bases, search indexed passages, and read extracted file text with that profile's OpenWebUI access.
Open `/mcp` in the owcli TUI to choose which tools to expose.
Chat, Notes, and Memories tools are off by default.
Reconnect your MCP client to apply changes.

## Development

Run the CLI in development mode:

```sh
npm run dev -- --help
```

Run typechecking, build, and tests:

```sh
npm run typecheck
npm run build
npm test
```
