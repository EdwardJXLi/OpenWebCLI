# OpenWebCLI (`owcli`)

`owcli` is a terminal client for OpenWebUI.

## Installation

### Prerequisites

Install Node.js `22.0.0` or newer.

### Build and Link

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
