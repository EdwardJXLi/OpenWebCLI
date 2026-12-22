export interface ServerFeaturesConfig {
  auth?: boolean;
  auth_sessions?: boolean;
  auth_trusted_header?: boolean;
  enable_login_form?: boolean;
  enable_signup?: boolean;
  enable_ldap?: boolean;
  enable_api_key?: boolean;
  enable_web_search?: boolean;
  enable_image_generation?: boolean;
  enable_code_interpreter?: boolean;
  enable_memories?: boolean;
  enable_folders?: boolean;
  enable_notes?: boolean;
  enable_channels?: boolean;
  enable_tools?: boolean;
  enable_tool_servers?: boolean;
  enable_tool_permissions?: boolean;
  enable_tool_permissions_auto?: boolean;
  [key: string]: unknown;
}

export interface ServerConfig {
  status?: boolean;
  name?: string;
  version?: string;
  default_models?: string | string[];
  default_prompt_suggestions?: Array<{
    title: string[];
    content: string;
  }>;
  features?: ServerFeaturesConfig;
  oauth?: {
    providers?: Record<string, string>;
  };
  [key: string]: unknown;
}

export interface SessionUserPermissions {
  chat?: {
    temporary?: boolean;
    temporary_enforced?: boolean;
    [key: string]: unknown;
  };
  features?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface SigninResult {
  id?: string;
  email?: string;
  name?: string;
  role?: string;
  profile_image_url?: string;
  token?: string;
  token_type?: string;
  expires_at?: number | null;
  permissions?: SessionUserPermissions;
  next_step?: 'mfa' | 'pending' | string;
  challenge_token?: string;
}

export interface SessionUser {
  id: string;
  email: string;
  name: string;
  role: string;
  profile_image_url?: string;
  permissions?: SessionUserPermissions;
  token?: string;
  expires_at?: number | null;
}

export interface UserSettings {
  ui?: {
    system?: string;
    models?: string[];
    params?: ChatParams;
    notificationEnabled?: boolean;
    webSearch?: 'always' | null;
    memory?: boolean;
    tools?: string[];
    terminalId?: string | null;
    temporaryChatByDefault?: boolean;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export interface OpenWebUIModel {
  id: string;
  name: string;
  owned_by?: string;
  object?: string;
  created?: number;
  direct?: boolean;
  info?: {
    id?: string;
    name?: string;
    base_model_id?: string | null;
    meta?: {
      description?: string;
      capabilities?: Record<string, boolean>;
      builtinTools?: Record<string, boolean>;
      defaultFeatureIds?: string[];
      defaultFilterIds?: string[];
      toolIds?: string[];
      skillIds?: string[];
      terminalId?: string;
      tags?: Array<{ name: string }>;
      [key: string]: unknown;
    };
    params?: ChatParams & {
      system?: string;
      function_calling?: 'native' | 'legacy' | 'default' | string;
      model_controls?: Record<string, unknown>;
    };
  };
  tags?: Array<{ name: string }>;
}

export interface ChatParams {
  temperature?: number;
  max_tokens?: number;
  top_p?: number;
  top_k?: number;
  min_p?: number;
  seed?: number;
  stop?: string[];
  frequency_penalty?: number;
  presence_penalty?: number;
  reasoning_effort?: string;
  think?: boolean | string;
  reasoning_tags?: boolean | [string, string];
  repeat_penalty?: number;
  repeat_last_n?: number;
  num_ctx?: number;
  num_batch?: number;
  num_keep?: number;
  num_thread?: number;
  num_gpu?: number;
  use_mmap?: boolean;
  use_mlock?: boolean;
  keep_alive?: string | number;
  mirostat?: number;
  mirostat_eta?: number;
  mirostat_tau?: number;
  tfs_z?: number;
  format?: string | Record<string, unknown>;
  response_format?: Record<string, unknown>;
  logit_bias?: string | Record<string, number>;
  stream_delta_chunk_size?: number;
  compact_token_threshold?: number;
  custom_params?: Record<string, unknown>;
  stream_response?: boolean;
  function_calling?: 'native' | 'legacy' | 'default' | string;
  tool_approval_mode?: 'full' | 'auto' | 'ask' | string;
  system?: string;
  [key: string]: unknown;
}

export interface ChatAttachment {
  type: 'file' | 'collection' | 'image';
  id: string;
  url?: string;
  name?: string;
  status?: string;
  size?: number;
  file?: Record<string, unknown>;
  collection_name?: string;
}

export interface ChatSource {
  source?: {
    id?: string;
    name?: string;
    url?: string;
    type?: string;
    file?: { id?: string };
  };
  document?: string[];
  metadata?: Array<Record<string, unknown>>;
  distances?: number[];
}

export interface ChatStatusEvent {
  action?: string;
  description?: string;
  done?: boolean;
  urls?: string[];
  query?: string;
}

export interface TokenUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  input_tokens?: number;
  output_tokens?: number;
}

export interface OutputContentPart {
  type?: string;
  text?: unknown;
  [key: string]: unknown;
}

export interface OutputItem {
  type?: string;
  id?: string;
  call_id?: string;
  name?: string;
  display_label?: string;
  status?: string;
  arguments?: unknown;
  content?: OutputContentPart[];
  summary?: OutputContentPart[] | string;
  output?: OutputContentPart[];
  files?: ChatAttachment[];
  result?: string | null;
  code?: string;
  lang?: string;
  role?: string;
  [key: string]: unknown;
}

export interface ChatMessageNode {
  id: string;
  parentId: string | null;
  childrenIds: string[];
  role: 'user' | 'assistant' | 'system';
  content: string;
  output?: OutputItem[];
  timestamp: number;
  models?: string[];
  model?: string;
  modelName?: string;
  modelIdx?: number;
  done?: boolean;
  error?: { content: string } | boolean;
  files?: ChatAttachment[];
  sources?: ChatSource[];
  statusHistory?: ChatStatusEvent[];
  usage?: TokenUsage;
  reasoning_content?: string;
}

export interface ChatHistory {
  currentId: string | null;
  messages: Record<string, ChatMessageNode>;
}

export interface ChatObject {
  id?: string;
  title: string;
  models?: string[];
  system?: string;
  params?: ChatParams;
  history: ChatHistory;
  messages?: ChatMessageNode[];
  files?: ChatAttachment[];
  tags?: string[];
  timestamp?: number;
}

export interface ChatResponse {
  id: string;
  user_id: string;
  title: string;
  chat: ChatObject;
  created_at: number;
  updated_at: number;
  share_id?: string | null;
  archived?: boolean;
  pinned?: boolean;
  folder_id?: string | null;
  meta?: Record<string, unknown>;
}

export interface ChatTitleIdResponse {
  id: string;
  title: string;
  updated_at: number;
  created_at: number;
  folder_id?: string | null;
  pinned?: boolean;
  archived?: boolean;
  share_id?: string | null;
}

export interface TagItem {
  id?: string;
  name: string;
  user_id?: string;
}

export interface FolderData {
  model_ids?: string[];
  system_prompt?: string;
  files?: Array<{
    type?: string;
    id?: string;
    name?: string;
    [key: string]: unknown;
  }>;
  [key: string]: unknown;
}

export interface FolderItem {
  id: string;
  name: string;
  parent_id?: string | null;
  user_id?: string;
  is_expanded?: boolean;
  unread_count?: number;
  meta?: {
    icon?: string;
    [key: string]: unknown;
  } | null;
  data?: FolderData | null;
  items?: Record<string, unknown> | null;
  created_at?: number;
  updated_at?: number;
}

export interface PromptItem {
  id?: string;
  command: string;
  title: string;
  name?: string;
  content: string;
  user_id?: string;
  timestamp?: number;
}

export interface NoteItem {
  id: string;
  title: string;
  created_at: number;
  updated_at: number;
  data?: {
    content?: { md?: string };
    page_id?: string;
    page_title?: string;
    pages?: Array<{
      id: string;
      title: string;
      parent_id?: string | null;
      content?: { md?: string };
    }>;
  } | null;
}

export interface FileItem {
  id: string;
  filename?: string;
  user_id?: string;
  meta?: {
    name?: string;
    content_type?: string;
    size?: number;
    [key: string]: unknown;
  };
  data?: {
    content?: string;
    status?: string;
    [key: string]: unknown;
  };
  created_at?: number;
  updated_at?: number;
}

export interface FileProcessStatus {
  status: 'pending' | 'processing' | 'completed' | 'failed' | string;
  error?: string;
}

export interface KnowledgeItem {
  id: string;
  name: string;
  description?: string;
  user_id?: string;
  files?: FileItem[];
  data?: {
    file_ids?: string[];
  };
  created_at?: number;
  updated_at?: number;
}

export interface KnowledgeFileItem extends FileItem {
  collection?: { id: string; name: string };
}

export interface KnowledgePage<T> {
  items: T[];
  total: number;
  next_page?: number;
}

export interface KnowledgeMatch {
  content: string;
  file_id?: string;
  filename?: string;
  source?: string;
  distance?: number;
}

export interface MemoryItem {
  id: string;
  content: string;
  user_id?: string;
  type?: 'user' | 'context';
  path?: string | null;
  created_at?: number;
  updated_at?: number;
}

export interface ToolItem {
  id: string;
  name: string;
  meta?: {
    description?: string;
    has_user_valves?: boolean;
  };
  specs?: Array<{
    name: string;
    description?: string;
    parameters?: Record<string, unknown>;
  }>;
  has_user_valves?: boolean;
  is_active?: boolean;
  authenticated?: boolean;
}

export interface ChatFeatures {
  voice?: boolean;
  web_search?: boolean;
  image_generation?: boolean;
  code_interpreter?: boolean;
  memory?: boolean;
}

export interface ToolQuestion {
  id: string;
  question: string;
  header?: string;
  options?: Array<{ label: string; description?: string }>;
  allow_other?: boolean;
}

export interface ToolInteractionRequest {
  id: string;
  name: string;
  arguments: unknown;
  kind: 'approval' | 'question';
  questions?: ToolQuestion[];
  signal?: AbortSignal;
}

export interface ToolInteractionResponse {
  action: 'approve' | 'reject' | 'answer';
  answers?: Record<string, unknown>;
  timed_out?: boolean;
}

export interface ChatCompletionMessage {
  role: string;
  content: string | Array<
    | { type: 'text'; text: string }
    | { type: 'image_url'; image_url: { url: string } }
  >;
}

export interface ChatCompletionRequest {
  model: string;
  messages: ChatCompletionMessage[];
  stream?: boolean;
  chat_id?: string;
  id?: string;
  session_id?: string;
  user_message?: ChatMessageNode;
  model_item?: OpenWebUIModel;
  params?: ChatParams;
  features?: ChatFeatures;
  files?: ChatAttachment[];
  tool_ids?: string[];
  filter_ids?: string[];
  skill_ids?: string[];
  terminal_id?: string;
  variables?: Record<string, string>;
  background_tasks?: {
    title_generation?: boolean;
    tags_generation?: boolean;
    follow_up_generation?: boolean;
  };
}

export type StreamEvent =
  | { type: 'delta'; content: string }
  | { type: 'reasoning'; content: string }
  | { type: 'sources'; sources: ChatSource[] }
  | { type: 'status'; status: ChatStatusEvent }
  | { type: 'usage'; usage: TokenUsage }
  | { type: 'selected_model'; modelId: string }
  | { type: 'error'; message: string }
  | { type: 'done' };
