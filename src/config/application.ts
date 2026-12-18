import { deepSeekWindow } from '../core/context/model-window';
import { isAbsolute, resolve } from 'node:path';
import { contextConfig } from '../core/context/config';
import { responseRateConfig } from '../core/chat-limits/response-rate-config';
import { traceConfig } from '../core/response-tracing/config';
import { llmAdmissionDefaults } from '../core/llm-admission';
import { llmRecoveryDefaults } from '../core/llm-recovery';
import {
  baseConfig,
  ConfigError,
  ownerParameter,
  positiveParameter,
  readConfigParameters,
  requiredParameter,
  versionParameters,
} from './index';
import type { ConfigOptions, ConfigValues } from './index';

function databasePath(cwd: string, values: ConfigValues) {
  const path = requiredParameter(values, 'DATABASE_PATH');
  if (path === ':memory:' || path.includes('\0'))
    throw new ConfigError('invalid', ['DATABASE_PATH']);
  return resolve(cwd, path);
}

function modelContext(values: ConfigValues) {
  const known = values.LLM_MODEL === 'deepseek-v4.1-flash';
  const configured = positiveParameter(
    values,
    'MODEL_CONTEXT_TOKENS',
    known ? deepSeekWindow.window : undefined,
  );
  const modelContextTokens = known ? Math.min(configured, deepSeekWindow.window) : configured;
  try {
    return contextConfig({ modelContextTokens });
  } catch {
    throw new ConfigError('invalid', ['MODEL_CONTEXT_TOKENS']);
  }
}

function vkOwner(values: ConfigValues) {
  const id = ownerParameter(values);
  const number = Number(id.slice(3));
  if (!Number.isSafeInteger(number) || number <= 0 || id !== `vk:${number}`) {
    throw new ConfigError('invalid', ['BOT_OWNER_ID']);
  }
  return id;
}

function llmAdmission(values: ConfigValues) {
  const parallel = positiveParameter(values, 'LLM_CONCURRENT_CALLS', llmAdmissionDefaults.parallel);
  const background = positiveParameter(
    values,
    'LLM_BACKGROUND_CALLS',
    llmAdmissionDefaults.background,
  );
  if (background > parallel) throw new ConfigError('invalid', ['LLM_BACKGROUND_CALLS']);
  const waitMs = positiveParameter(values, 'LLM_SLOT_WAIT_MS', llmAdmissionDefaults.waitMs);
  if (waitMs > 2_147_483_647) throw new ConfigError('invalid', ['LLM_SLOT_WAIT_MS']);
  return Object.freeze({ parallel, background, waitMs });
}

function llmRecovery(values: ConfigValues) {
  const failureThreshold = positiveParameter(
    values,
    'LLM_SERVER_FAILURE_THRESHOLD',
    llmRecoveryDefaults.failureThreshold,
  );
  const failureWindowMs = positiveParameter(
    values,
    'LLM_SERVER_FAILURE_WINDOW_MS',
    llmRecoveryDefaults.failureWindowMs,
  );
  const initialPauseMs = positiveParameter(
    values,
    'LLM_PROVIDER_PAUSE_MS',
    llmRecoveryDefaults.initialPauseMs,
  );
  const maxPauseMs = positiveParameter(
    values,
    'LLM_PROVIDER_MAX_PAUSE_MS',
    llmRecoveryDefaults.maxPauseMs,
  );
  if (maxPauseMs < initialPauseMs) throw new ConfigError('invalid', ['LLM_PROVIDER_MAX_PAUSE_MS']);
  return Object.freeze({ failureThreshold, failureWindowMs, initialPauseMs, maxPauseMs });
}

function retentionConfig(values: ConfigValues) {
  const messageRetentionDays = positiveParameter(
    values,
    'MESSAGE_RETENTION_DAYS',
    undefined,
    86_400_000,
  );
  try {
    return traceConfig({ messageRetentionDays });
  } catch {
    throw new ConfigError('invalid', ['MESSAGE_RETENTION_DAYS']);
  }
}

export function loadApplicationConfig(options?: ConfigOptions) {
  const { cwd, values, redact } = readConfigParameters(options);
  const base = baseConfig(values);
  const ownerId = vkOwner(values);
  const auxiliaryModel =
    values.LLM_AUX_MODEL === undefined
      ? 'claude-haiku-5-5'
      : requiredParameter(values, 'LLM_AUX_MODEL');
  function assignedModel(key: 'LLM_RECAP_MODEL' | 'LLM_DELEGATION_MODEL') {
    const value = values[key];
    if (value === undefined || value === '') return auxiliaryModel;
    if (value === 'hy4-flash' || value === 'claude-haiku-5-5' || value === auxiliaryModel)
      return value;
    throw new ConfigError('invalid', [key]);
  }
  const delegationMode = values.LLM_DELEGATION_MODE ?? 'baseline';
  if (delegationMode !== 'baseline' && delegationMode !== 'direct' && delegationMode !== 'trial')
    throw new ConfigError('invalid', ['LLM_DELEGATION_MODE']);
  const documents = values.VK_DOCUMENTS_ENABLED;
  if (documents !== undefined && documents !== '' && documents !== '0' && documents !== '1')
    throw new ConfigError('invalid', ['VK_DOCUMENTS_ENABLED']);
  const workspace = values.DOCUMENT_WORKSPACE_DIR;
  if (workspace && (!isAbsolute(workspace) || workspace.includes('\0')))
    throw new ConfigError('invalid', ['DOCUMENT_WORKSPACE_DIR']);
  const speechApiKey = values.OPENAI_API_KEY?.trim()
    ? requiredParameter(values, 'OPENAI_API_KEY')
    : undefined;
  const images = values.VK_IMAGE_GENERATION_ENABLED;
  if (images !== undefined && images !== '' && images !== '0' && images !== '1')
    throw new ConfigError('invalid', ['VK_IMAGE_GENERATION_ENABLED']);
  const imageApiKey = images === '1' ? requiredParameter(values, 'OPENAI_API_KEY') : undefined;
  const search = values.WEB_SEARCH_ENABLED;
  if (search !== undefined && search !== '' && search !== '0' && search !== '1')
    throw new ConfigError('invalid', ['WEB_SEARCH_ENABLED']);
  const extract = values.TAVILY_EXTRACT_ENABLED;
  if (extract && extract !== '0' && extract !== '1')
    throw new ConfigError('invalid', ['TAVILY_EXTRACT_ENABLED']);
  const quota = (name: 'TAVILY_RESEARCH_DAILY_CREDITS' | 'TAVILY_RESEARCH_CHAT_CREDITS') =>
    !values[name] || values[name] === '0' ? 0 : positiveParameter(values, name);
  const bot = quota('TAVILY_RESEARCH_DAILY_CREDITS');
  const chat = quota('TAVILY_RESEARCH_CHAT_CREDITS');
  const webSearch =
    search === '1'
      ? Object.freeze({
          serper: values.SERPER_API_KEY?.trim()
            ? requiredParameter(values, 'SERPER_API_KEY')
            : undefined,
          tavily: values.TAVILY_API_KEY?.trim()
            ? requiredParameter(values, 'TAVILY_API_KEY')
            : undefined,
          ...(extract === '1' && { extract: true }),
          ...(bot && chat ? { research: Object.freeze({ bot, chat }) } : {}),
        })
      : undefined;
  if (webSearch && (webSearch.extract || webSearch.research) && !webSearch.tavily)
    throw new ConfigError('missing', ['TAVILY_API_KEY']);
  const sessionSecret = requiredParameter(values, 'LLM_SESSION_SECRET');
  if (
    [base.vk.token, base.llm.apiKey, speechApiKey, webSearch?.serper, webSearch?.tavily].includes(
      sessionSecret,
    )
  ) {
    throw new ConfigError('invalid', ['LLM_SESSION_SECRET']);
  }
  const tracing = retentionConfig(values);
  const intervalMs = positiveParameter(values, 'SUMMARY_INTERVAL_MS', 300_000);
  if (intervalMs > 2147483647) throw new ConfigError('invalid', ['SUMMARY_INTERVAL_MS']);
  const defaults = responseRateConfig();
  const floodWindowMs = positiveParameter(
    values,
    'CHAT_MENTION_FLOOD_WINDOW_MS',
    defaults.floodWindowMs,
  );
  if (floodWindowMs > 8_640_000_000_000_000 - Date.now()) {
    throw new ConfigError('invalid', ['CHAT_MENTION_FLOOD_WINDOW_MS']);
  }
  const responseRate = responseRateConfig({
    responsesPerMinute: positiveParameter(
      values,
      'CHAT_RESPONSES_PER_MINUTE',
      defaults.responsesPerMinute,
    ),
    floodThreshold: positiveParameter(
      values,
      'CHAT_MENTION_FLOOD_THRESHOLD',
      defaults.floodThreshold,
    ),
    floodWindowMs,
  });
  return Object.freeze({
    config: Object.freeze({
      ...base,
      authorization: Object.freeze({ ...base.authorization, ownerId }),
      vk: Object.freeze({ ...base.vk, groupId: positiveParameter(values, 'VK_GROUP_ID') }),
      ...(values.VK_MINI_APP_ID && { miniAppId: positiveParameter(values, 'VK_MINI_APP_ID') }),
      databasePath: databasePath(cwd, values),
      context: modelContext(values),
      llmAdmission: llmAdmission(values),
      llmRecovery: llmRecovery(values),
      delegationMode,
      auxiliaryModel,
      delegationModel: assignedModel('LLM_DELEGATION_MODEL'),
      recapModel: assignedModel('LLM_RECAP_MODEL'),
      summaries: Object.freeze({
        intervalMs,
        fragmentSize: positiveParameter(values, 'SUMMARY_FRAGMENT_SIZE', 250),
      }),
      ...(values.HISTORY_MODEL_PATH?.trim() && {
        historyModelPath: resolve(cwd, values.HISTORY_MODEL_PATH.trim()),
      }),
      sessionSecret,
      ...(workspace && { documentWorkspaceDir: workspace }),
      ...(documents === '1' && {
        documents: true as const,
      }),
      ...(imageApiKey && { images: Object.freeze({ apiKey: imageApiKey }) }),
      ...(webSearch && { webSearch }),
      ...(speechApiKey && { speech: Object.freeze({ apiKey: speechApiKey }) }),
      tracing,
      responseRate,
    }),
    redact,
  });
}

export type ApplicationConfig = ReturnType<typeof loadApplicationConfig>['config'];

export function loadWebConfig(options?: ConfigOptions) {
  const { cwd, values } = readConfigParameters(options);
  const origin = values.WEB_ORIGIN || 'http://localhost';
  const url = URL.parse(origin);
  if (
    !url ||
    url.origin !== origin ||
    !(
      url.protocol === 'https:' ||
      (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
    )
  ) {
    throw new ConfigError('invalid', ['WEB_ORIGIN']);
  }
  for (const key of ['VK_ID_CLIENT_ID', 'VK_MINI_APP_ID'] as const) {
    if (values[key] && !/^[1-9]\d*$/.test(values[key])) throw new ConfigError('invalid', [key]);
  }
  function miniHostingOrigin(key: 'WEB_MINI_ORIGIN' | 'WEB_MINI_DEV_ORIGIN') {
    const origin = values[key];
    if (!origin) return;
    const url = URL.parse(origin);
    if (!url || url.protocol !== 'https:' || url.origin !== origin || !values.VK_MINI_APP_ID)
      throw new ConfigError('invalid', [key]);
    return origin;
  }
  const miniOrigin = miniHostingOrigin('WEB_MINI_ORIGIN');
  const miniDevOrigin = miniHostingOrigin('WEB_MINI_DEV_ORIGIN');
  const authPath = resolve(cwd, values.WEB_AUTH_DATABASE_PATH || '.awesome-bot-web/auth.sqlite');
  if (
    authPath.startsWith(resolve(cwd, 'web') + '/') ||
    authPath.startsWith(resolve(cwd, 'node_modules') + '/') ||
    authPath.startsWith(resolve(cwd, 'dist') + '/') ||
    authPath.split('/').some((part) => ['backups', '.awesome-bot-maintenance'].includes(part)) ||
    (values.DATABASE_PATH && authPath === resolve(cwd, values.DATABASE_PATH))
  ) {
    throw new ConfigError('invalid', ['WEB_AUTH_DATABASE_PATH']);
  }
  return {
    origin,
    miniOrigin,
    ...(miniDevOrigin && { miniDevOrigin }),
    vkRedirectUri: url.hostname === 'localhost' && !url.port ? origin : origin + '/auth/return',
    authPath,
    ownerId: vkOwner(values),
    vkClientId: values.VK_ID_CLIENT_ID || undefined,
    miniAppId: values.VK_MINI_APP_ID || undefined,
    miniSecret: values.VK_MINI_APP_SECRET || undefined,
  };
}
export type WebConfig = ReturnType<typeof loadWebConfig>;

export function loadPromptConfig(options?: ConfigOptions) {
  const { cwd, values } = readConfigParameters(options);
  return {
    databasePath: databasePath(cwd, values),
    context: modelContext(values),
    versioning: versionParameters(values),
  };
}

export function loadMembershipHistoryConfig(options?: ConfigOptions) {
  const { cwd, values } = readConfigParameters(options);
  return {
    databasePath: databasePath(cwd, values),
    token: requiredParameter(values, 'VK_TOKEN'),
    groupId: positiveParameter(values, 'VK_GROUP_ID'),
  };
}

export function loadResolutionConfig(options?: ConfigOptions) {
  const { cwd, values } = readConfigParameters(options);
  return { databasePath: databasePath(cwd, values), ownerId: vkOwner(values) };
}

export function loadBackupConfig(options?: ConfigOptions) {
  const { cwd, values } = readConfigParameters(options);
  return {
    databasePath: databasePath(cwd, values),
    messageRetentionDays: retentionConfig(values).messageRetentionDays,
  };
}
