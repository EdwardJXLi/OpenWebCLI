import fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import {
  AppConfig,
  AppConfigSchema,
  MCP_TOOL_DEFAULTS,
  type McpSettings,
  type McpToolCategory,
  ProfileConfig,
  ResolvedConnection,
  type Session,
} from './types.js';

export function getConfigPath(): string {
  if (process.env.OWCLI_CONFIG_PATH) {
    return path.resolve(process.env.OWCLI_CONFIG_PATH);
  }
  const xdgConfigHome = process.env.XDG_CONFIG_HOME;
  const baseDir = xdgConfigHome
    ? path.resolve(xdgConfigHome)
    : path.join(os.homedir(), '.config');
  return path.join(baseDir, 'openwebcli', 'config.json');
}

export function normalizeServerUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  const withScheme = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : `http://${trimmed}`;
  return withScheme.replace(/\/+$/, '');
}

export async function loadConfig(configPath = getConfigPath()): Promise<AppConfig> {
  try {
    const raw = await fs.readFile(configPath, 'utf8');
    const parsed = JSON.parse(raw) as unknown;
    return AppConfigSchema.parse(parsed);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return { activeProfile: 'default', profiles: {} };
    }
    throw err;
  }
}

async function withConfigLock<T>(configPath: string, action: () => Promise<T>): Promise<T> {
  await fs.mkdir(path.dirname(configPath), { recursive: true, mode: 0o700 });
  const lockPath = `${configPath}.lock`;
  const ownerName = `owner-${process.pid}`;
  const ownerPath = path.join(lockPath, ownerName);
  const started = Date.now();
  let ownerless = false;

  for (;;) {
    try {
      await fs.mkdir(lockPath, { mode: 0o700 });
      try {
        await fs.writeFile(ownerPath, '', { mode: 0o600 });
      } catch (err) {
        await fs.rm(ownerPath, { force: true }).catch(() => {});
        await fs.rmdir(lockPath).catch(() => {});
        throw err;
      }
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    }

    try {
      const entries = await fs.readdir(lockPath);
      ownerless = entries.length === 0;
      const owner = entries.length === 1 ? entries[0]?.match(/^owner-(\d+)$/) : null;
      if (owner?.[1]) {
        try {
          process.kill(Number(owner[1]), 0);
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code === 'ESRCH') {
            // Only the process that removes the recorded owner can remove this lock directory.
            await fs.unlink(path.join(lockPath, owner[0]));
            await fs.rmdir(lockPath).catch((removeError: NodeJS.ErrnoException) => {
              if (removeError.code !== 'ENOENT' && removeError.code !== 'ENOTEMPTY') throw removeError;
            });
            continue;
          }
        }
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw err;
    }
    if (Date.now() - started >= 5000) {
      const recovery = ownerless
        ? '. If no other owcli process is running, remove this empty directory and retry.'
        : '';
      throw new Error(`Timed out waiting for configuration lock: ${lockPath}${recovery}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }

  try {
    return await action();
  } finally {
    await fs.unlink(ownerPath);
    await fs.rmdir(lockPath);
  }
}

async function writeConfig(
  config: AppConfig,
  configPath: string,
): Promise<void> {
  const validated = AppConfigSchema.parse(config);
  const serialized = `${JSON.stringify(validated, null, 2)}\n`;
  const tempPath = `${configPath}.tmp-${randomUUID()}`;
  try {
    await fs.writeFile(tempPath, serialized, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    await fs.rename(tempPath, configPath);
    await fs.chmod(configPath, 0o600);
  } finally {
    await fs.rm(tempPath, { force: true });
  }
}

export async function saveConfig(config: AppConfig, configPath = getConfigPath()): Promise<void> {
  await withConfigLock(configPath, () => writeConfig(config, configPath));
}

async function updateConfig(
  configPath: string,
  update: (config: AppConfig) => void,
): Promise<AppConfig> {
  return withConfigLock(configPath, async () => {
    const config = await loadConfig(configPath);
    update(config);
    await writeConfig(config, configPath);
    return config;
  });
}

function resolveMcpSettings(config: AppConfig): McpSettings {
  return { ...MCP_TOOL_DEFAULTS, ...config.mcp };
}

export async function loadMcpSettings(configPath = getConfigPath()): Promise<McpSettings> {
  return resolveMcpSettings(await loadConfig(configPath));
}

export async function setMcpToolEnabled(
  category: McpToolCategory,
  enabled: boolean,
  configPath = getConfigPath(),
): Promise<McpSettings> {
  const config = await updateConfig(configPath, (current) => {
    current.mcp = { ...current.mcp, [category]: enabled };
  });
  return resolveMcpSettings(config);
}

function sameServerOrigin(left: string, right: string): boolean {
  try {
    return new URL(normalizeServerUrl(left)).origin === new URL(normalizeServerUrl(right)).origin;
  } catch {
    return false;
  }
}

export async function upsertProfile(
  profileName: string,
  profile: ProfileConfig,
  options: { setActive?: boolean; configPath?: string; preservePreferences?: boolean } = {},
): Promise<AppConfig> {
  const configPath = options.configPath ?? getConfigPath();
  return updateConfig(configPath, (config) => {
    const existing = config.profiles[profileName];
    const preserve = options.preservePreferences && existing && sameServerOrigin(existing.url, profile.url);
    config.profiles[profileName] = {
      ...profile,
      ...(preserve ? {
        defaultModel: profile.defaultModel ?? existing.defaultModel,
        defaultSystemPrompt: profile.defaultSystemPrompt ?? existing.defaultSystemPrompt,
      } : {}),
      url: normalizeServerUrl(profile.url),
    };
    if (options.setActive ?? true) config.activeProfile = profileName;
  });
}

export async function updateActiveProfileFields(
  patch: Partial<ProfileConfig>,
  options: { profile?: string; configPath?: string } = {},
): Promise<AppConfig> {
  const configPath = options.configPath ?? getConfigPath();
  return updateConfig(configPath, (config) => {
    const name = options.profile ?? config.activeProfile ?? 'default';
    const existing = config.profiles[name];
    if (!existing) throw new Error(`Profile "${name}" does not exist.`);
    config.profiles[name] = {
      ...existing,
      ...patch,
      url: patch.url ? normalizeServerUrl(patch.url) : existing.url,
    };
  });
}

export async function refreshProfileSession(
  connection: ResolvedConnection,
  refresh: (session: Session) => Promise<{ token: string; session: Session }>,
  configPath = getConfigPath(),
): Promise<{ token: string; session: Session }> {
  // A second rotation with a spent refresh token can revoke the entire session.
  return withConfigLock(configPath, async () => {
    const config = await loadConfig(configPath);
    const profile = config.profiles[connection.profileName];
    if (!profile?.session || !profile.token || profile.session.id !== connection.session?.id ||
        normalizeServerUrl(profile.url) !== connection.url) {
      throw new Error('The saved session changed. Reconnect to the profile.');
    }
    if (profile.token !== connection.token && profile.session.expiresAt * 1000 > Date.now()) {
      return { token: profile.token, session: profile.session };
    }
    const credentials = await refresh(profile.session);
    if (credentials.session.id !== profile.session.id) throw new Error('Unexpected session ID.');
    Object.assign(profile, credentials);
    await writeConfig(config, configPath);
    return credentials;
  });
}

export async function removeProfile(
  profileName: string,
  configPath = getConfigPath(),
): Promise<AppConfig> {
  return updateConfig(configPath, (config) => {
    delete config.profiles[profileName];
    if (config.activeProfile === profileName) {
      config.activeProfile = Object.keys(config.profiles)[0] ?? 'default';
    }
  });
}

export async function setActiveProfile(
  profileName: string,
  configPath = getConfigPath(),
): Promise<AppConfig> {
  return updateConfig(configPath, (config) => {
    if (!config.profiles[profileName]) throw new Error(`Profile "${profileName}" does not exist.`);
    config.activeProfile = profileName;
  });
}

export interface ConnectionOverrides {
  profile?: string;
  url?: string;
  token?: string;
  configPath?: string;
}

export async function resolveConnection(
  overrides: ConnectionOverrides = {},
): Promise<ResolvedConnection | null> {
  const config = await loadConfig(overrides.configPath);
  const profileName =
    overrides.profile ??
    process.env.OWCLI_PROFILE ??
    config.activeProfile ??
    'default';

  const savedProfile = config.profiles[profileName];
  const envUrl = process.env.OPENWEBUI_URL ?? process.env.OWCLI_URL;
  const envToken =
    process.env.OPENWEBUI_API_KEY ??
    process.env.OPENWEBUI_TOKEN ??
    process.env.OWCLI_TOKEN;

  const rawUrl = overrides.url ?? envUrl ?? savedProfile?.url;
  if (!rawUrl) {
    return null;
  }

  const profile = savedProfile && sameServerOrigin(savedProfile.url, rawUrl) ? savedProfile : undefined;
  const url = normalizeServerUrl(rawUrl);
  const tokenOverride = overrides.token ?? envToken;
  return {
    profileName,
    url,
    token: tokenOverride ?? profile?.token,
    session: tokenOverride === undefined && profile && normalizeServerUrl(profile.url) === url
      ? profile.session : undefined,
    authType: profile?.authType,
    headers: profile?.headers ? { ...profile.headers } : {},
    email: profile?.email,
    name: profile?.name,
    defaultModel: profile?.defaultModel,
    defaultSystemPrompt: profile?.defaultSystemPrompt,
  };
}
