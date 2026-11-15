import type {
  ChatFeatures,
  ChatParams,
  OpenWebUIModel,
  ServerConfig,
  SessionUser,
  ToolItem,
  UserSettings,
} from './types.js';

export interface ResolvedModelDefaults {
  features: ChatFeatures;
  toolIds: string[];
  filterIds: string[];
  skillIds: string[];
  terminalId?: string;
  capabilities: Record<string, boolean>;
  builtinTools: Record<string, boolean>;
}

export function getModelCapabilities(model?: OpenWebUIModel): Record<string, boolean> {
  return model?.info?.meta?.capabilities ?? {};
}

export function getModelBuiltinTools(model?: OpenWebUIModel): Record<string, boolean> {
  return model?.info?.meta?.builtinTools ?? {};
}

export function isModelCapabilityEnabled(
  model: OpenWebUIModel | undefined,
  key: string,
  defaultValue = true,
): boolean {
  const caps = getModelCapabilities(model);
  return caps[key] ?? defaultValue;
}

export type FeatureKey =
  | 'web_search'
  | 'code_interpreter'
  | 'image_generation'
  | 'memory';

export type FeatureAvailability = Record<FeatureKey, boolean>;

export interface FeatureContext {
  model?: OpenWebUIModel;
  serverConfig?: ServerConfig | null;
  user?: SessionUser | null;
  terminalId?: string | null;
}

function userAllowsFeature(user: SessionUser | null | undefined, key: FeatureKey): boolean {
  if (!user || user.role === 'admin') {
    return true;
  }
  const permissions = user.permissions as
    | { features?: Record<string, unknown> }
    | undefined;
  const features = permissions?.features;
  if (!features || typeof features !== 'object') {
    return true;
  }
  return features[key] !== false;
}

export function getFeatureAvailability(context: FeatureContext): FeatureAvailability {
  const { model, serverConfig, user } = context;
  const caps = getModelCapabilities(model);
  const serverFeatures = serverConfig?.features;
  const capAllows = (key: FeatureKey) => caps[key] ?? true;
  const serverAllows = (key: string) => serverFeatures?.[key] !== false;
  const terminalId = context.terminalId ?? model?.info?.meta?.terminalId;

  return {
    web_search:
      capAllows('web_search') &&
      serverAllows('enable_web_search') &&
      userAllowsFeature(user, 'web_search'),
    code_interpreter:
      !terminalId &&
      capAllows('code_interpreter') &&
      serverAllows('enable_code_interpreter') &&
      userAllowsFeature(user, 'code_interpreter'),
    image_generation:
      capAllows('image_generation') &&
      serverAllows('enable_image_generation') &&
      userAllowsFeature(user, 'image_generation'),
    memory:
      capAllows('memory') &&
      serverAllows('enable_memories') &&
      userAllowsFeature(user, 'memory'),
  };
}

export interface ToolContext {
  serverConfig?: ServerConfig | null;
  tools?: ToolItem[];
}

export function isToolIdAvailable(toolId: string, context: ToolContext = {}): boolean {
  const serverFeatures = context.serverConfig?.features;
  if (toolId.startsWith('server:')) {
    return serverFeatures?.enable_tool_servers !== false;
  }
  return serverFeatures?.enable_tools !== false;
}

export function filterToolIds(toolIds: string[], context: ToolContext = {}): string[] {
  const toolsById = context.tools
    ? new Map(context.tools.map((tool) => [tool.id, tool]))
    : undefined;
  const seen = new Set<string>();
  const available: string[] = [];

  for (const toolId of toolIds) {
    if (seen.has(toolId) || !isToolIdAvailable(toolId, context)) {
      continue;
    }
    if (toolsById) {
      const tool = toolsById.get(toolId);
      if (!tool || tool.authenticated === false) {
        continue;
      }
    }
    seen.add(toolId);
    available.push(toolId);
  }

  return available;
}

export function resolveModelDefaults(options: {
  model?: OpenWebUIModel;
  serverConfig?: ServerConfig | null;
  userSettings?: UserSettings | null;
  user?: SessionUser | null;
  tools?: ToolItem[];
}): ResolvedModelDefaults {
  const { model, serverConfig, userSettings, user, tools } = options;
  const meta = model?.info?.meta;
  const capabilities = getModelCapabilities(model);
  const builtinTools = getModelBuiltinTools(model);
  const defaultFeatureIds = Array.isArray(meta?.defaultFeatureIds)
    ? meta.defaultFeatureIds
    : [];

  const serverFeatures = serverConfig?.features;
  const availability = getFeatureAvailability({ model, serverConfig, user });
  const webSearchForAllChats = userSettings?.ui?.webSearch === 'always';

  const memorySetting =
    typeof userSettings?.ui?.memory === 'boolean'
      ? userSettings.ui.memory
      : Boolean(serverFeatures?.enable_memories);

  const defaultToolIds = Array.isArray(meta?.toolIds)
    ? meta.toolIds
    : Array.isArray(userSettings?.ui?.tools)
      ? userSettings.ui.tools
      : [];

  return {
    features: {
      voice: false,
      web_search:
        availability.web_search &&
        (defaultFeatureIds.includes('web_search') || webSearchForAllChats),
      code_interpreter:
        availability.code_interpreter &&
        defaultFeatureIds.includes('code_interpreter'),
      image_generation:
        availability.image_generation &&
        defaultFeatureIds.includes('image_generation'),
      memory: availability.memory && memorySetting,
    },
    toolIds: filterToolIds(defaultToolIds, { serverConfig, tools }),
    filterIds: Array.isArray(meta?.defaultFilterIds) ? [...meta.defaultFilterIds] : [],
    skillIds: Array.isArray(meta?.skillIds) ? [...meta.skillIds] : [],
    terminalId: typeof meta?.terminalId === 'string' && meta.terminalId ? meta.terminalId : undefined,
    capabilities,
    builtinTools,
  };
}

export function buildCompletionFeatures(
  features: ChatFeatures,
  model?: OpenWebUIModel,
  context: FeatureContext = {},
): ChatFeatures {
  const availability = getFeatureAvailability({ ...context, model });

  return {
    voice: false,
    web_search: Boolean(features.web_search) && availability.web_search,
    code_interpreter:
      Boolean(features.code_interpreter) && availability.code_interpreter,
    image_generation:
      Boolean(features.image_generation) && availability.image_generation,
    memory: Boolean(features.memory) && availability.memory,
  };
}

export function buildCompletionParams(
  chatParams: ChatParams,
  userSettings?: UserSettings | null,
  model?: OpenWebUIModel,
): ChatParams | undefined {
  const merged: ChatParams = {
    ...(userSettings?.ui?.params ?? {}),
    ...chatParams,
  };
  const requestedFunctionCalling = merged.function_calling;
  delete merged.function_calling;
  if (
    requestedFunctionCalling === 'native' ||
    requestedFunctionCalling === 'legacy'
  ) {
    merged.function_calling = requestedFunctionCalling;
  } else {
    const modelFunctionCalling = model?.info?.params?.function_calling;
    if (modelFunctionCalling === 'native' || modelFunctionCalling === 'legacy') {
      merged.function_calling = modelFunctionCalling;
    }
  }
  const cleaned = Object.fromEntries(
    Object.entries(merged).filter(([, v]) => v !== undefined),
  ) as ChatParams;
  return Object.keys(cleaned).length > 0 ? cleaned : undefined;
}

export function buildPromptVariables(
  user?: SessionUser | null,
): Record<string, string> {
  const now = new Date();
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const dateStr = now.toISOString().slice(0, 10);
  const timeStr = now.toTimeString().slice(0, 8);
  const weekday = now.toLocaleDateString('en-US', { weekday: 'long' });

  return {
    '{{USER_NAME}}': user?.name ?? '',
    '{{USER_EMAIL}}': user?.email ?? '',
    '{{USER_LANGUAGE}}': 'en-US',
    '{{CURRENT_DATE}}': dateStr,
    '{{CURRENT_TIME}}': timeStr,
    '{{CURRENT_DATETIME}}': `${dateStr} ${timeStr}`,
    '{{CURRENT_TIMEZONE}}': tz,
    '{{CURRENT_WEEKDAY}}': weekday,
  };
}
