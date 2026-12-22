import { z } from 'zod';

export const AuthTypeSchema = z.enum([
  'api_key',
  'password',
  'ldap',
  'oidc',
  'trusted_header',
]);

export type AuthType = z.infer<typeof AuthTypeSchema>;

const SessionSchema = z.object({
  id: z.string().min(1),
  expiresAt: z.number(),
  refreshToken: z.string().min(1),
  requestId: z.string().uuid(),
});

export type Session = z.infer<typeof SessionSchema>;

export const ProfileConfigSchema = z.object({
  url: z.string().min(1),
  token: z.string().optional(),
  session: SessionSchema.optional(),
  authType: AuthTypeSchema.optional(),
  headers: z.record(z.string(), z.string()).optional(),
  email: z.string().optional(),
  name: z.string().optional(),
  defaultModel: z.string().optional(),
  defaultSystemPrompt: z.string().optional(),
});

export type ProfileConfig = z.infer<typeof ProfileConfigSchema>;

export const MCP_TOOL_DEFAULTS = { knowledge: true, chat: false, notes: false, memories: false };
export type McpToolCategory = keyof typeof MCP_TOOL_DEFAULTS;
export type McpSettings = Record<McpToolCategory, boolean>;

export const AppConfigSchema = z.object({
  activeProfile: z.string().default('default'),
  profiles: z.record(z.string(), ProfileConfigSchema).default({}),
  mcp: z.object({
    knowledge: z.boolean().optional(),
    chat: z.boolean().optional(),
    notes: z.boolean().optional(),
    memories: z.boolean().optional(),
  }).optional(),
});

export type AppConfig = z.infer<typeof AppConfigSchema>;

export interface ResolvedConnection {
  profileName: string;
  url: string;
  token?: string;
  session?: Session;
  authType?: AuthType;
  headers: Record<string, string>;
  email?: string;
  name?: string;
  defaultModel?: string;
  defaultSystemPrompt?: string;
}
