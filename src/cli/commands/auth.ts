import { Command } from 'commander';
import { ApiError, OpenWebUIClient } from '../../api/client.js';
import type { ServerConfig, SigninResult } from '../../api/types.js';
import {
  loadConfig,
  normalizeServerUrl,
  removeProfile,
  setActiveProfile,
  upsertProfile,
} from '../../config/store.js';
import type { AuthType, Session } from '../../config/types.js';
import {
  createClient,
  createClientFromOptions,
  promptLine,
  promptSecret,
  type GlobalCliOptions,
} from '../context.js';
import { browserLogin, buildOAuthLoginUrl, extractTokenFromInput, openExternalUrl } from '../oidc.js';

interface LoginCommandOptions extends GlobalCliOptions {
  method?: string;
  apiKey?: string;
  email?: string;
  password?: string;
  username?: string;
  name?: string;
  provider?: string;
  oidcToken?: string;
  header?: string[];
  browser?: boolean;
  createApiKey?: boolean;
  model?: string;
}

function parseHeaders(headerList: string[] = []): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const item of headerList) {
    const idx = item.indexOf(':');
    if (idx <= 0) {
      throw new Error(`Invalid header "${item}". Expected "Name: Value".`);
    }
    const key = item.slice(0, idx).trim();
    const val = item.slice(idx + 1).trim();
    headers[key] = val;
  }
  return headers;
}

async function resolveMfaIfNeeded(
  client: OpenWebUIClient,
  result: SigninResult,
): Promise<SigninResult> {
  if (result.next_step === 'pending') {
    throw new Error('Your account is pending administrator approval.');
  }
  if ((result.next_step === 'mfa' || result.next_step === 'verify') && result.challenge_token) {
    const code = await promptLine('Enter 2FA/MFA code');
    return client.verifyMfa(result.challenge_token, code, result.next_step === 'verify');
  }
  return result;
}

function describeAvailableMethods(config: ServerConfig | null): string[] {
  const methods: string[] = ['api-key'];
  if (!config?.features || config.features.enable_login_form !== false) {
    methods.push('password');
  }
  if (config?.features?.enable_ldap) {
    methods.push('ldap');
  }
  if (config?.features?.enable_signup) {
    methods.push('signup');
  }
  if (config?.oauth?.providers && Object.keys(config.oauth.providers).length > 0) {
    methods.push('oidc');
  }
  if (config?.features?.auth_trusted_header) {
    methods.push('trusted-header');
  }
  return methods;
}

export async function performLogout(
  profileArg?: string,
  globals: GlobalCliOptions = {},
): Promise<{ profile: string; url: string }> {
  const config = await loadConfig();
  const target = profileArg ?? globals.profile ?? config.activeProfile;
  const existing = config.profiles[target];
  if (!existing) {
    throw new Error(`Profile "${target}" does not exist.`);
  }

  if (existing.token) {
    try {
      const client = createClient({ ...existing, profileName: target, headers: existing.headers ?? {} });
      await client.signout();
    } catch {
      // Ignore server signout errors when cleaning local profile
    }
  }

  await removeProfile(target);
  return { profile: target, url: existing.url };
}

export function registerLogoutCommand(program: Command): void {
  program
    .command('logout [profile]')
    .description('Sign out and remove a saved profile')
    .action(async (profileArg: string | undefined, _opts: unknown, cmd: Command) => {
      const { profile } = await performLogout(
        profileArg,
        cmd.optsWithGlobals<GlobalCliOptions>(),
      );
      process.stdout.write(`Removed profile "${profile}".\n`);
    });
}

export function registerAuthCommand(program: Command): void {
  const auth = program.command('auth').description('Manage OpenWebUI authentication and profiles');

  auth
    .command('login')
    .description('Authenticate with an OpenWebUI server and save a profile')
    .option('--method <method>', 'Auth method: auto, api-key, password, ldap, signup, oidc, trusted-header', 'auto')
    .option('--api-key <key>', 'API key or JWT token')
    .option('--email <email>', 'Account email (password or signup)')
    .option('--password <password>', 'Account password')
    .option('--username <user>', 'LDAP username')
    .option('--name <name>', 'Display name (for signup)')
    .option('--provider <provider>', 'OAuth/OIDC provider key (for example: oidc, google, github)')
    .option('--oidc-token <token>', 'External OIDC/OAuth access token for token exchange')
    .option('--header <name:value>', 'Trusted header for proxy auth (repeatable)', (val, prev: string[] = []) => [...prev, val])
    .option('--no-browser', 'Do not open browser automatically during OIDC login')
    .option('--create-api-key', 'Create or fetch a persistent API key after login')
    .option('--model <model>', 'Default model ID for this profile')
    .action(async (cmdOpts: LoginCommandOptions, cmd: Command) => {
      const globals = cmd.optsWithGlobals<GlobalCliOptions>();
      const profileName = globals.profile ?? process.env.OWCLI_PROFILE ?? 'default';

      const rawUrl =
        globals.url ??
        process.env.OPENWEBUI_URL ??
        (await promptLine('OpenWebUI server URL', 'http://localhost:3000'));
      const serverUrl = normalizeServerUrl(rawUrl);

      const probeClient = new OpenWebUIClient({ url: serverUrl });
      let serverConfig: ServerConfig | null = null;
      try {
        serverConfig = await probeClient.getConfig();
      } catch {
        // Proceed even if /api/config is unreachable or behind auth proxy
      }

      const availableMethods = describeAvailableMethods(serverConfig);
      let method = cmdOpts.method ?? 'auto';
      if (method === 'auto') {
        if (cmdOpts.apiKey) {
          method = 'api-key';
        } else if (cmdOpts.oidcToken || cmdOpts.provider) {
          method = 'oidc';
        } else if (cmdOpts.username) {
          method = 'ldap';
        } else if (cmdOpts.header && cmdOpts.header.length > 0) {
          method = 'trusted-header';
        } else if (cmdOpts.email) {
          method = 'password';
        } else {
          const defaultChoice = availableMethods.includes('oidc') &&
            serverConfig?.features?.enable_login_form === false
            ? 'oidc'
            : 'api-key';
          method = await promptLine(
            `Auth method (${availableMethods.join(', ')})`,
            defaultChoice,
          );
        }
      }

      let token: string | undefined;
      let session: Session | undefined;
      let authType: AuthType;
      let headers: Record<string, string> = cmdOpts.header ? parseHeaders(cmdOpts.header) : {};
      let userEmail: string | undefined;
      let userName: string | undefined;

      if (method === 'api-key') {
        authType = 'api_key';
        const raw = cmdOpts.apiKey ?? (await promptSecret('API Key or JWT token'));
        token = extractTokenFromInput(raw);
      } else if (method === 'password') {
        authType = 'password';
        const email = cmdOpts.email ?? (await promptLine('Email'));
        const password = cmdOpts.password ?? (await promptSecret('Password'));
        let res = await probeClient.signin(email, password);
        res = await resolveMfaIfNeeded(probeClient, res);
        token = res.token;
        userEmail = res.email;
        userName = res.name;
      } else if (method === 'ldap') {
        authType = 'ldap';
        const user = cmdOpts.username ?? (await promptLine('LDAP username'));
        const password = cmdOpts.password ?? (await promptSecret('LDAP password'));
        let res = await probeClient.ldapSignin(user, password);
        res = await resolveMfaIfNeeded(probeClient, res);
        token = res.token;
        userEmail = res.email;
        userName = res.name;
      } else if (method === 'signup') {
        authType = 'password';
        const name = cmdOpts.name ?? (await promptLine('Name'));
        const email = cmdOpts.email ?? (await promptLine('Email'));
        const password = cmdOpts.password ?? (await promptSecret('Password'));
        let res = await probeClient.signup(name, email, password);
        res = await resolveMfaIfNeeded(probeClient, res);
        token = res.token;
        userEmail = res.email;
        userName = res.name;
      } else if (method === 'trusted-header') {
        authType = 'trusted_header';
        if (Object.keys(headers).length === 0) {
          const headerPair = await promptLine(
            'Trusted header (Name: Value)',
            'X-User-Email: user@example.com',
          );
          headers = parseHeaders([headerPair]);
        }
      } else if (method === 'oidc' || method === 'oauth') {
        authType = 'oidc';
        const configuredProviders = serverConfig?.oauth?.providers
          ? Object.keys(serverConfig.oauth.providers)
          : [];
        const provider =
          cmdOpts.provider ??
          (configuredProviders.length === 1
            ? configuredProviders[0]!
            : await promptLine(
                configuredProviders.length > 0
                  ? `OIDC/OAuth provider (${configuredProviders.join(', ')})`
                  : 'OIDC/OAuth provider key',
                configuredProviders[0] ?? 'oidc',
              ));

        if (cmdOpts.oidcToken) {
          let res = await probeClient.exchangeOAuthToken(provider, cmdOpts.oidcToken);
          res = await resolveMfaIfNeeded(probeClient, res);
          token = res.token;
          userEmail = res.email;
          userName = res.name;
        } else if (serverConfig?.features?.auth_sessions) {
          ({ token, session } = await browserLogin(probeClient, provider, url => {
            process.stderr.write(`OpenWebUI sign-in URL: ${url}\n`);
            if (cmdOpts.browser !== false) void openExternalUrl(url);
          }));
        } else {
          const loginUrl = buildOAuthLoginUrl(serverUrl, provider);
          process.stderr.write(`OpenWebUI OIDC/OAuth URL: ${loginUrl}\n`);
          if (cmdOpts.browser !== false) {
            const opened = await openExternalUrl(loginUrl);
            if (!opened) {
              process.stderr.write('Could not launch browser automatically; open the URL above manually.\n');
            }
          }
          process.stderr.write(
            'After completing sign-in in your browser, paste either:\n' +
              '  1. An API key from Settings > Account, or\n' +
              '  2. The session token from browser DevTools (localStorage.token or cookie "token").\n',
          );
          const raw = await promptSecret('Token or API key');
          token = extractTokenFromInput(raw);
        }
      } else {
        throw new Error(`Unsupported auth method "${method}".`);
      }

      if (authType !== 'trusted_header' && !token) {
        throw new Error('Authentication did not yield a token.');
      }

      const authedClient = new OpenWebUIClient({ url: serverUrl, token, headers });
      const user = await authedClient.getSessionUser();
      userEmail = user.email || userEmail;
      userName = user.name || userName;

      if (cmdOpts.createApiKey && token) {
        try {
          const existing = await authedClient.getApiKey();
          if (existing.api_key) {
            token = existing.api_key;
            authType = 'api_key';
          } else {
            const created = await authedClient.createApiKey();
            if (created.api_key) {
              token = created.api_key;
              authType = 'api_key';
            }
          }
        } catch (err) {
          if (err instanceof ApiError) {
            process.stderr.write(`Warning: could not fetch/create API key (${err.detail}). Keeping session token.\n`);
          }
        }
      }

      if (serverConfig?.features?.auth_sessions && (authType === 'password' || authType === 'ldap')) {
        ({ token, session } = await authedClient.createSession());
      }
      await upsertProfile(profileName, {
        url: serverUrl,
        token,
        session: authType === 'api_key' ? undefined : session,
        authType,
        headers: Object.keys(headers).length > 0 ? headers : undefined,
        email: userEmail,
        name: userName,
        defaultModel: cmdOpts.model,
      }, { preservePreferences: true });

      process.stdout.write(
        `Authenticated as ${userName ?? userEmail ?? user.id} (${user.role}) on ${serverUrl} [profile: ${profileName}]\n`,
      );
    });

  auth
    .command('status')
    .description('Verify current credentials and show server/user info')
    .option('--json', 'Output JSON')
    .action(async (cmdOpts: { json?: boolean }, cmd: Command) => {
      const globals = cmd.optsWithGlobals<GlobalCliOptions>();
      const { client, connection } = await createClientFromOptions(globals, true);
      const [user, version] = await Promise.all([
        client.getSessionUser(),
        client.getVersion().catch(() => null),
      ]);

      const payload = {
        profile: connection.profileName,
        url: connection.url,
        authType: connection.authType ?? 'env',
        version: version?.version ?? null,
        user: {
          id: user.id,
          name: user.name,
          email: user.email,
          role: user.role,
        },
      };

      if (cmdOpts.json) {
        process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
        return;
      }

      process.stdout.write(`Profile: ${payload.profile}\n`);
      process.stdout.write(`Server:  ${payload.url}${payload.version ? ` (v${payload.version})` : ''}\n`);
      process.stdout.write(`User:    ${user.name} <${user.email}> (${user.role})\n`);
    });

  auth
    .command('profiles')
    .description('List saved connection profiles')
    .option('--json', 'Output JSON')
    .action(async (cmdOpts: { json?: boolean }) => {
      const config = await loadConfig();
      if (cmdOpts.json) {
        const profiles = Object.fromEntries(Object.entries(config.profiles).map(([name, profile]) => [
          name,
          {
            ...profile,
            token: profile.token ? '[REDACTED]' : undefined,
            session: undefined,
            headers: profile.headers
              ? Object.fromEntries(Object.keys(profile.headers).map((header) => [header, '[REDACTED]']))
              : undefined,
          },
        ]));
        process.stdout.write(`${JSON.stringify({ ...config, profiles }, null, 2)}\n`);
        return;
      }

      const names = Object.keys(config.profiles);
      if (names.length === 0) {
        process.stdout.write('No saved profiles. Run `owcli auth login`.\n');
        return;
      }

      for (const name of names) {
        const p = config.profiles[name]!;
        const marker = name === config.activeProfile ? '*' : ' ';
        process.stdout.write(
          `${marker} ${name}\t${p.url}\t${p.email ?? ''}\t(${p.authType ?? 'token'})\n`,
        );
      }
    });

  auth
    .command('use <profile>')
    .description('Switch active profile')
    .action(async (profile: string) => {
      await setActiveProfile(profile);
      process.stdout.write(`Active profile set to "${profile}".\n`);
    });

  auth
    .command('logout [profile]')
    .description('Sign out and remove a saved profile')
    .action(async (profileArg: string | undefined, _opts: unknown, cmd: Command) => {
      const { profile } = await performLogout(
        profileArg,
        cmd.optsWithGlobals<GlobalCliOptions>(),
      );
      process.stdout.write(`Removed profile "${profile}".\n`);
    });

  const apiKeyCmd = auth.command('api-key').description('Manage OpenWebUI account API key');

  apiKeyCmd
    .command('show')
    .description('Show current account API key')
    .action(async (_opts: unknown, cmd: Command) => {
      const { client } = await createClientFromOptions(cmd.optsWithGlobals<GlobalCliOptions>());
      const res = await client.getApiKey();
      process.stdout.write(`${res.api_key ?? '(none)'}\n`);
    });

  apiKeyCmd
    .command('create')
    .description('Generate a new API key for the current account')
    .option('--save', 'Save the generated API key into the active profile')
    .action(async (opts: { save?: boolean }, cmd: Command) => {
      const globals = cmd.optsWithGlobals<GlobalCliOptions>();
      const { client, connection } = await createClientFromOptions(globals);
      const res = await client.createApiKey();
      if (opts.save) {
        const config = await loadConfig();
        const existing = config.profiles[connection.profileName];
        if (existing) {
          await upsertProfile(connection.profileName, {
            ...existing,
            token: res.api_key,
            session: undefined,
            authType: 'api_key',
          });
        }
      }
      process.stdout.write(`${res.api_key}\n`);
    });

  apiKeyCmd
    .command('delete')
    .description('Revoke the account API key')
    .action(async (_opts: unknown, cmd: Command) => {
      const { client } = await createClientFromOptions(cmd.optsWithGlobals<GlobalCliOptions>());
      await client.deleteApiKey();
      process.stdout.write('API key revoked.\n');
    });
}
