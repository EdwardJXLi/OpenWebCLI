# OpenWebCLI (`owcli`)

`owcli` is a terminal client for OpenWebUI. It provides an interactive terminal interface and scriptable commands for chat, models, files, knowledge bases, and memories.

## Installation

### Prerequisites

Install Node.js `22.0.0` or newer.

### Install Dependencies and Build

```sh
npm install
npm run build
```

To install `owcli` globally from the repository:

```sh
npm link
```

## Configuration

Set your OpenWebUI server URL and credentials with environment variables, or save a profile in `~/.config/openwebcli/config.json`:

- `OPENWEBUI_URL`: Base URL of your OpenWebUI instance (for example, `http://localhost:3000`).
- `OPENWEBUI_API_KEY`: API key or JWT token for authentication.
- `OWCLI_PROFILE`: Profile name to use instead of the active saved profile.
- `OWCLI_CONFIG_PATH`: Custom path to the configuration file.

## Development

Run the CLI in development mode without building:

```sh
npm run dev -- --help
```

Check types, build, and run tests:

```sh
npm run typecheck
npm run build
npm test
```
