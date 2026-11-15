import type {
  ChatFeatures,
  ChatParams,
  OpenWebUIModel,
  ServerConfig,
  SessionUser,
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

export function resolveModelDefaults(options: {
  model?: OpenWebUIModel;
  serverConfig?: ServerConfig | null;
  userSettings?: UserSettings | null;
}): ResolvedModelDefaults {
  const { model, serverConfig, userSettings } = options;
  const meta = model?.info?.meta;
  const capabilities = getModelCapabilities(model);
  const builtinTools = getModelBuiltinTools(model);
  const defaultFeatureIds = Array.isArray(meta?.defaultFeatureIds)
    ? meta.defaultFeatureIds
    : [];

  const serverFeatures = serverConfig?.features;
  const capAllows = (capKey: string) => capabilities[capKey] ?? true;

  const webSearchDefault =
    defaultFeatureIds.includes('web_search') &&
    capAllows('web_search') &&
    (serverFeatures?.enable_web_search ?? true);

  const codeInterpreterDefault =
    defaultFeatureIds.includes('code_interpreter') &&
    capAllows('code_interpreter') &&
    (serverFeatures?.enable_code_interpreter ?? true);

  const imageGenDefault =
    defaultFeatureIds.includes('image_generation') &&
    capAllows('image_generation') &&
    (serverFeatures?.enable_image_generation ?? true);

  const memorySetting =
    typeof userSettings?.ui?.memory === 'boolean'
      ? userSettings.ui.memory
      : Boolean(serverFeatures?.enable_memories);

  const memoryDefault =
    (defaultFeatureIds.includes('memory') || memorySetting) &&
    capAllows('memory') &&
    (serverFeatures?.enable_memories ?? true);

  return {
    features: {
      voice: false,
      web_search: webSearchDefault,
      code_interpreter: codeInterpreterDefault,
      image_generation: imageGenDefault,
      memory: memoryDefault,
    },
    toolIds: Array.isArray(meta?.toolIds) ? [...meta.toolIds] : [],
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
): ChatFeatures {
  const caps = getModelCapabilities(model);
  const allow = (key: string) => caps[key] ?? true;

  return {
    voice: false,
    web_search: Boolean(features.web_search) && allow('web_search'),
    code_interpreter: Boolean(features.code_interpreter) && allow('code_interpreter'),
    image_generation: Boolean(features.image_generation) && allow('image_generation'),
    memory: Boolean(features.memory) && allow('memory'),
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
  if (!merged.function_calling && model?.info?.params?.function_calling) {
    merged.function_calling = model.info.params.function_calling;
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
