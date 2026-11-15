import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  AppConfig,
  AppConfigSchema,
  ProfileConfig,
  ResolvedConnection,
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

export async function saveConfig(
  config: AppConfig,
  configPath = getConfigPath(),
): Promise<void> {
  const dir = path.dirname(configPath);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const validated = AppConfigSchema.parse(config);
  const serialized = `${JSON.stringify(validated, null, 2)}\n`;
  const tempPath = `${configPath}.tmp-${process.pid}-${Date.now()}`;
  await fs.writeFile(tempPath, serialized, { encoding: 'utf8', mode: 0o600 });
  await fs.rename(tempPath, configPath);
  await fs.chmod(configPath, 0o600);
}

export async function upsertProfile(
  profileName: string,
  profile: ProfileConfig,
  options: { setActive?: boolean; configPath?: string } = {},
): Promise<AppConfig> {
  const configPath = options.configPath ?? getConfigPath();
  const config = await loadConfig(configPath);
  const normalized: ProfileConfig = {
    ...profile,
    url: normalizeServerUrl(profile.url),
  };
  config.profiles[profileName] = normalized;
  if (options.setActive ?? true) {
    config.activeProfile = profileName;
  }
  await saveConfig(config, configPath);
  return config;
}

export async function updateActiveProfileFields(
  patch: Partial<ProfileConfig>,
  options: { profile?: string; configPath?: string } = {},
): Promise<AppConfig> {
  const configPath = options.configPath ?? getConfigPath();
  const config = await loadConfig(configPath);
  const name = options.profile ?? config.activeProfile ?? 'default';
  const existing = config.profiles[name];
  if (!existing) {
    throw new Error(`Profile "${name}" does not exist.`);
  }
  config.profiles[name] = {
    ...existing,
    ...patch,
    url: patch.url ? normalizeServerUrl(patch.url) : existing.url,
  };
  await saveConfig(config, configPath);
  return config;
}

export async function removeProfile(
  profileName: string,
  configPath = getConfigPath(),
): Promise<AppConfig> {
  const config = await loadConfig(configPath);
  delete config.profiles[profileName];
  if (config.activeProfile === profileName) {
    const remaining = Object.keys(config.profiles);
    config.activeProfile = remaining[0] ?? 'default';
  }
  await saveConfig(config, configPath);
  return config;
}

export async function setActiveProfile(
  profileName: string,
  configPath = getConfigPath(),
): Promise<AppConfig> {
  const config = await loadConfig(configPath);
  if (!config.profiles[profileName]) {
    throw new Error(`Profile "${profileName}" does not exist.`);
  }
  config.activeProfile = profileName;
  await saveConfig(config, configPath);
  return config;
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

  const profile = config.profiles[profileName];
  const envUrl = process.env.OPENWEBUI_URL ?? process.env.OWCLI_URL;
  const envToken =
    process.env.OPENWEBUI_API_KEY ??
    process.env.OPENWEBUI_TOKEN ??
    process.env.OWCLI_TOKEN;

  const rawUrl = overrides.url ?? envUrl ?? profile?.url;
  if (!rawUrl) {
    return null;
  }

  return {
    profileName,
    url: normalizeServerUrl(rawUrl),
    token: overrides.token ?? envToken ?? profile?.token,
    authType: profile?.authType,
    headers: profile?.headers ? { ...profile.headers } : {},
    email: profile?.email,
    name: profile?.name,
    defaultModel: profile?.defaultModel,
    defaultSystemPrompt: profile?.defaultSystemPrompt,
  };
}
