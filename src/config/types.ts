import type { UserId } from '../contracts/index';

export const configParameters = [
  'VK_TOKEN',
  'VK_GATEWAY_SOCKET',
  'OPENCODE_API_KEY',
  'OPENAI_API_KEY',
  'LLM_MODEL',
  'LLM_AUX_MODEL',
  'LLM_RECAP_MODEL',
  'LLM_DELEGATION_MODEL',
  'LLM_DELEGATION_MODE',
  'LLM_CONCURRENT_CALLS',
  'LLM_BACKGROUND_CALLS',
  'LLM_SLOT_WAIT_MS',
  'LLM_SERVER_FAILURE_THRESHOLD',
  'LLM_SERVER_FAILURE_WINDOW_MS',
  'LLM_PROVIDER_PAUSE_MS',
  'LLM_PROVIDER_MAX_PAUSE_MS',
  'SUMMARY_INTERVAL_MS',
  'SUMMARY_FRAGMENT_SIZE',
  'SUMMARY_WAIT_MS',
  'SUMMARY_THRESHOLD_TOKENS',
  'HISTORY_MODEL_PATH',
  'VK_DOCUMENTS_ENABLED',
  'DOCUMENT_WORKSPACE_DIR',
  'VK_IMAGE_GENERATION_ENABLED',
  'WEB_SEARCH_ENABLED',
  'TAVILY_EXTRACT_ENABLED',
  'TAVILY_RESEARCH_DAILY_CREDITS',
  'TAVILY_RESEARCH_CHAT_CREDITS',
  'SERPER_API_KEY',
  'TAVILY_API_KEY',
  'LOG_LEVEL',
  'BOT_OWNER_ID',
  'WEB_ORIGIN',
  'WEB_MINI_ORIGIN',
  'WEB_MINI_DEV_ORIGIN',
  'WEB_AUTH_DATABASE_PATH',
  'VK_ID_CLIENT_ID',
  'VK_MINI_APP_ID',
  'VK_MINI_APP_SECRET',
  'ADMIN_REVOCATION_REASON_MAX_LENGTH',
  'ADMIN_REVOCATION_REASON_RETENTION_DAYS',
  'VERSION_TEXT_MAX_LENGTH',
  'VERSION_MAX_PER_ENTITY',
  'CHAT_RESPONSES_PER_MINUTE',
  'CHAT_MENTION_FLOOD_THRESHOLD',
  'CHAT_MENTION_FLOOD_WINDOW_MS',
  'VK_GROUP_ID',
  'DATABASE_PATH',
  'MODEL_CONTEXT_TOKENS',
  'MESSAGE_RETENTION_DAYS',
  'LLM_SESSION_SECRET',
] as const;
export type ConfigParameter = (typeof configParameters)[number];
export const logLevels = ['debug', 'info', 'warn', 'error', 'fatal', 'silent'] as const;
export type LogLevel = (typeof logLevels)[number];

export interface AppConfig {
  readonly versioning: import('../contracts/versioning').VersionLimits;
  readonly authorization: {
    readonly ownerId: UserId;
    readonly reasonMaxLength: number;
    readonly reasonRetentionDays: number;
  };
  readonly vk: { readonly token: string; readonly gatewaySocket?: string };
  readonly llm: { readonly provider: 'opencode'; readonly apiKey: string; readonly model: string };
  readonly log: { readonly level: LogLevel };
}

export type Redact = (text: string) => string;
export interface LoadedConfig {
  readonly config: AppConfig;
  readonly redact: Redact;
}
