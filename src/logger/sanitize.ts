import { isAnswerCheck, scoreRevision } from '../contracts/answer-score';
import { isModelRole, isModelTraceId, modelEffort } from '../contracts/model-profile';
import { ConfigError, configErrorCodes } from '../config/errors';
import { searchKinds } from '../web-search/types';
import { configParameters } from '../config/types';
import { applicationFailures, webFailureReasons } from './types';
import type { ErrorCategory, LogEvent } from './types';

// Не читать геттеры, не вызывать toJSON и не передавать исходный объект сериализатору.
export function ownData(object: unknown, key: string): unknown {
  if (typeof object !== 'object' || object === null) return undefined;
  try {
    return Object.getOwnPropertyDescriptor(object, key)?.value;
  } catch {
    return undefined;
  }
}

export function safeEvent(input: unknown): LogEvent | undefined {
  const event = ownData(input, 'event');
  if (event === 'answer_score') {
    const traceId = ownData(input, 'traceId'),
      check = ownData(input, 'check'),
      score = ownData(input, 'score');
    if (
      isModelTraceId(traceId) &&
      isAnswerCheck(check) &&
      ownData(input, 'version') === scoreRevision &&
      (score === 0 || score === 1 || score === null)
    )
      return { event, traceId, check, score, version: scoreRevision };
    return;
  }
  if (event === 'model_span') {
    const role = ownData(input, 'role');
    const traceId = ownData(input, 'traceId');
    const durationMs = ownData(input, 'durationMs');
    if (
      isModelRole(role) &&
      ownData(input, 'effort') === modelEffort[role] &&
      isModelTraceId(traceId) &&
      typeof durationMs === 'number' &&
      Number.isSafeInteger(durationMs) &&
      durationMs >= 0
    )
      return { event, role, effort: modelEffort[role], traceId, durationMs };
    return;
  }
  if (event === 'get_weather') {
    const outcome = ownData(input, 'outcome'),
      durationMs = ownData(input, 'durationMs');
    if (
      (outcome === 'loaded' ||
        outcome === 'cached' ||
        outcome === 'shared' ||
        outcome === 'denied' ||
        outcome === 'unavailable' ||
        outcome === 'limit') &&
      typeof durationMs === 'number' &&
      Number.isSafeInteger(durationMs) &&
      durationMs >= 0
    )
      return { event, outcome, durationMs };
    return;
  }
  if (event === 'web_search') {
    const provider = ownData(input, 'provider');
    const outcome = ownData(input, 'outcome');
    const durationMs = ownData(input, 'durationMs');
    const mode = searchKinds.find((kind) => kind === ownData(input, 'mode'));
    const depth = ownData(input, 'depth');
    if (
      (provider === 'serper' || provider === 'tavily') &&
      (outcome === 'ok' ||
        outcome === 'empty' ||
        outcome === 'quota' ||
        outcome === 'unavailable') &&
      typeof durationMs === 'number' &&
      Number.isSafeInteger(durationMs) &&
      durationMs >= 0
    )
      return {
        event,
        provider,
        outcome,
        durationMs,
        ...(mode && { mode }),
        ...(provider === 'tavily' && (depth === 'basic' || depth === 'advanced') && { depth }),
      };
    return undefined;
  }
  if (event === 'web_request') {
    const operation = ownData(input, 'operation');
    const status = ownData(input, 'status');
    for (const allowed of [
      'owner',
      'access',
      'cabinet',
      'logout',
      'vk_start',
      'vk_return',
      'mini',
      'unknown',
    ] as const) {
      if (
        operation === allowed &&
        typeof status === 'number' &&
        Number.isInteger(status) &&
        status >= 100 &&
        status <= 599
      ) {
        const reason = ownData(input, 'reason');
        if (reason === undefined) return { event, operation: allowed, status };
        const safe = webFailureReasons.find((candidate) => candidate === reason);
        return safe ? { event, operation: allowed, status, reason: safe } : undefined;
      }
    }
    return undefined;
  }
  if (event === 'vk_connection') {
    const reason = ownData(input, 'reason');
    for (const supported of [
      'startup',
      'lost_position',
      'renew_server',
      'invalid_response',
      'transport_error',
      'previous_position',
      'new_position',
      'delivery_allowed',
      'delivery_unavailable',
    ] as const)
      if (reason === supported) return { event, reason: supported };
    return undefined;
  }
  if (event === 'trace_stats' && ownData(input, 'window') === 'run') {
    const keys = [
      'full_write_failed',
      'size_exceeded',
      'minimal_saved',
      'trace_write_failed',
    ] as const;
    const fields = Object.fromEntries(keys.map((k) => [k, ownData(input, k)]));
    if (keys.every((k) => Number.isSafeInteger(fields[k]) && (fields[k] as number) >= 0))
      return { event, window: 'run', ...fields } as LogEvent;
  }
  if (event === 'context_stats' && ownData(input, 'window') === 'run') {
    const keys = [
      'missing_system_prompt',
      'static_budget_too_small',
      'current_message_too_large',
      'photo_unavailable',
      'photo_multiple',
      'internal_error',
      'cancelled',
      'unavailable',
      'deadline_exceeded',
    ] as const;
    const fields = Object.fromEntries(keys.map((key) => [key, ownData(input, key)]));
    if (keys.every((key) => Number.isSafeInteger(fields[key]) && (fields[key] as number) >= 0))
      return { event, window: 'run', ...fields } as LogEvent;
  }
  if (event === 'router_silence') {
    const reason = ownData(input, 'reason'),
      count = ownData(input, 'count');
    if (
      (reason === 'reply_other' || reason === 'reply_unknown' || reason === 'mention_flood') &&
      typeof count === 'number' &&
      Number.isSafeInteger(count) &&
      count >= 0
    )
      return { event, reason, count };
  }
  if (event === 'router_stats' && ownData(input, 'window') === 'run') {
    const n = ownData(input, 'senderUnknown');
    if (Number.isSafeInteger(n) && (n as number) >= 0)
      return { event, window: 'run', senderUnknown: n as number };
  }
  if (event === 'group_address') {
    const outcome = ownData(input, 'outcome');
    if (
      outcome === 'answer' ||
      outcome === 'silence' ||
      outcome === 'invalid_format' ||
      outcome === 'incomplete' ||
      outcome === 'provider_error' ||
      outcome === 'timeout' ||
      outcome === 'cancelled'
    )
      return { event, outcome };
  }
  if (event === 'task_choice') {
    const attempt = ownData(input, 'attempt');
    const outcome = ownData(input, 'outcome');
    if (
      (attempt === 1 || attempt === 2) &&
      (outcome === 'accepted' ||
        outcome === 'length' ||
        outcome === 'invalid_json' ||
        outcome === 'invalid_shape' ||
        outcome === 'empty' ||
        outcome === 'refused' ||
        outcome === 'tool_calls' ||
        outcome === 'error' ||
        outcome === 'missing_source' ||
        outcome === 'unavailable' ||
        outcome === 'invalidated')
    )
      return { event, attempt, outcome };
  }
  if (event === 'persona_reply') {
    const outcome = ownData(input, 'outcome');
    const value = (field: string) => {
      const n = ownData(input, field);
      return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : null;
    };
    const durationMs = value('durationMs'),
      waitMs = value('waitMs'),
      modelMs = value('modelMs');
    if (
      durationMs !== null &&
      waitMs !== null &&
      modelMs !== null &&
      (outcome === 'model' ||
        outcome === 'replay' ||
        outcome === 'quota' ||
        outcome === 'unavailable' ||
        outcome === 'invalid' ||
        outcome === 'cancelled')
    )
      return {
        event,
        outcome,
        durationMs,
        waitMs,
        modelMs,
        inputTokens: value('inputTokens'),
        outputTokens: value('outputTokens'),
        version: value('version'),
      };
  }
  if (event === 'llm_admission') {
    const outcome = ownData(input, 'outcome');
    if (
      outcome === 'rate_limit' ||
      outcome === 'llm_wait_timeout' ||
      outcome === 'llm_provider_paused'
    )
      return { event, outcome };
  }
  if (event === 'queue_storage') {
    const stage = ownData(input, 'stage'),
      reason = ownData(input, 'reason'),
      outcome = ownData(input, 'outcome'),
      durationMs = ownData(input, 'durationMs');
    if (
      (stage === 'check' ||
        stage === 'renew' ||
        stage === 'maintenance' ||
        stage === 'dispatch' ||
        stage === 'finish' ||
        stage === 'release') &&
      (reason === 'busy' ||
        reason === 'locked' ||
        reason === 'corrupt' ||
        reason === 'io' ||
        reason === 'lost_ownership' ||
        reason === 'storage_failed') &&
      (outcome === 'waiting' || outcome === 'recovered' || outcome === 'stopped') &&
      typeof durationMs === 'number' &&
      Number.isSafeInteger(durationMs) &&
      durationMs >= 0
    )
      return { event, stage, reason, outcome, durationMs };
  }
  if (event === 'queue_stats' && ownData(input, 'window') === 'run') {
    const keys = [
      'depthQueued',
      'depthRunning',
      'waitCount',
      'waitTotalMs',
      'waitMaxMs',
      'rejected',
      'expired',
      'interrupted',
    ] as const;
    const fields = Object.fromEntries(keys.map((key) => [key, ownData(input, key)]));
    if (keys.every((key) => Number.isSafeInteger(fields[key]) && (fields[key] as number) >= 0)) {
      return { event, window: 'run', ...fields } as LogEvent;
    }
  }
  if (event === 'profile_update_stats') {
    const messages = ownData(input, 'messages'),
      attempts = ownData(input, 'attempts'),
      recorded = ownData(input, 'recorded'),
      outcome = ownData(input, 'outcome');
    if (
      typeof messages === 'number' &&
      Number.isSafeInteger(messages) &&
      messages > 0 &&
      attempts === 1 &&
      typeof recorded === 'number' &&
      Number.isSafeInteger(recorded) &&
      recorded >= 0 &&
      recorded <= messages &&
      (outcome === 'processed' || outcome === 'discarded')
    )
      return { event, messages, attempts, recorded, outcome };
  }
  if (event === 'config_loaded') return { event };
  if (
    event === 'application_ready' ||
    event === 'application_stopped' ||
    event === 'prompt_initialized' ||
    event === 'chat_resolved'
  )
    return { event };
  if (event === 'application_failed') {
    const reason = applicationFailures.find((candidate) => candidate === ownData(input, 'reason'));
    if (reason) return { event, reason };
  }
  if (event === 'cabinet_readiness' || event === 'cabinet_listener') {
    const state = ownData(input, 'state');
    if (
      event === 'cabinet_readiness' &&
      (state === 'ready' ||
        state === 'compatible' ||
        state === 'unknown' ||
        state === 'incompatible' ||
        state === 'unavailable')
    )
      return { event, state };
    if (
      event === 'cabinet_listener' &&
      (state === 'ready' ||
        state === 'directory_missing' ||
        state === 'occupied' ||
        state === 'permission' ||
        state === 'unavailable')
    )
      return { event, state };
    return;
  }
  if (event === 'component_error') {
    const category = ownData(input, 'category');
    if (
      category === 'configuration' ||
      category === 'type' ||
      category === 'range' ||
      category === 'unknown'
    ) {
      return { event, category };
    }
  }
  if (event === 'config_invalid') {
    const code = ownData(input, 'code');
    if (!configErrorCodes.some((candidate) => candidate === code)) return undefined;
    const inputParameters = ownData(input, 'parameters');
    const supplied = new Set<unknown>();
    if (Array.isArray(inputParameters)) {
      // Перечисляем только собственные data-поля, не вызывая методы переданного массива.
      try {
        for (const [key, descriptor] of Object.entries(
          Object.getOwnPropertyDescriptors(inputParameters),
        )) {
          if (/^(0|[1-9]\d*)$/.test(key) && 'value' in descriptor) supplied.add(descriptor.value);
        }
      } catch {
        /* Недоступные поля не включаются в событие. */
      }
    }
    return {
      event,
      code: code as (typeof configErrorCodes)[number],
      parameters: configParameters.filter((parameter) => supplied.has(parameter)),
    };
  }
  return undefined;
}

export function errorCategory(error: unknown): ErrorCategory {
  try {
    if (error instanceof ConfigError) return 'configuration';
    if (error instanceof TypeError) return 'type';
    if (error instanceof RangeError) return 'range';
  } catch {
    /* Не исследуем недоверенный прототип. */
  }
  return 'unknown';
}

export function errorText(error: unknown): string {
  if (typeof error === 'string') return error;
  const values = [ownData(error, 'message'), ownData(error, 'stack')];
  const cause = ownData(error, 'cause');
  values.push(typeof cause === 'string' ? cause : ownData(cause, 'message'));
  return values.filter((value): value is string => typeof value === 'string').join('\n');
}
