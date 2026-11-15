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

Run `owcli auth login` to authenticate and save a profile to `~/.config/openwebcli/config.json`. Supported methods include API key, email and password (with 2FA/MFA), LDAP, signup, trusted headers, and OIDC/OAuth.

You can also configure connections with environment variables:

- `OPENWEBUI_URL`: Base URL of your OpenWebUI instance (for example, `http://localhost:3000`).
- `OPENWEBUI_API_KEY`: API key or JWT token for authentication.
- `OWCLI_PROFILE`: Profile name to use instead of the active saved profile.
- `OWCLI_CONFIG_PATH`: Custom path to the configuration file.

## Usage

Launch the interactive terminal interface:

```sh
owcli
```

Run one-shot commands for scripts or automation:

```sh
owcli auth login
owcli auth status
owcli ask "Summarize this repository"
owcli models list
owcli chats list
owcli files list
owcli knowledge list
owcli memories list
```

Run `owcli --help` or `owcli <command> --help` for all command flags.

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
