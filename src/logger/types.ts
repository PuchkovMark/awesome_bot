import type { ConfigErrorCode } from '../config/errors';
import type { ConfigParameter } from '../config/types';

export type ErrorCategory = 'configuration' | 'type' | 'range' | 'unknown';
export type EventLevel = 'debug' | 'info' | 'warn' | 'error' | 'fatal';
export const applicationFailures = [
  'invalid_arguments',
  'storage_failed',
  'missing_system_prompt',
  'static_budget_too_small',
  'prompt_unreadable',
  'prompt_conflict',
  'resolution_failed',
  'queue_owned',
  'queue_failed',
  'vk_failed',
  'ready_timeout',
  'stop_failed',
  'stop_timeout',
] as const;
export type ApplicationFailure = (typeof applicationFailures)[number];
export const webFailureReasons = [
  'wrong_origin',
  'invalid_content_type',
  'invalid_request',
  'stale_request',
  'not_sent',
  'outcome_unknown',
  'request_too_large',
  'sign_in_required',
  'forbidden',
  'invalid_login',
  'invalid_launch',
  'mini_signature_mismatch',
  'mini_app_mismatch',
  'mini_issued_in_future',
  'mini_expired',
  'mini_already_used',
  'vk_id_not_configured',
  'mini_not_configured',
  'vk_unavailable',
  'profile_unverified',
  'not_found',
  'unavailable',
] as const;
export type WebFailureReason = (typeof webFailureReasons)[number];
export type LogEvent =
  | {
      event: 'answer_score';
      version: typeof import('../contracts/answer-score').scoreRevision;
      traceId: string;
      check: import('../contracts/answer-score').AnswerCheck;
      score: 0 | 1 | null;
    }
  | ({ event: 'model_span'; durationMs: number } & import('../contracts/model-profile').ModelTrace)
  | {
      event: 'web_request';
      operation:
        'owner' | 'access' | 'cabinet' | 'logout' | 'vk_start' | 'vk_return' | 'mini' | 'unknown';
      status: number;
      reason?: WebFailureReason;
    }
  | {
      event: 'vk_connection';
      reason:
        | 'startup'
        | 'lost_position'
        | 'renew_server'
        | 'invalid_response'
        | 'transport_error'
        | 'previous_position'
        | 'new_position'
        | 'delivery_allowed'
        | 'delivery_unavailable';
    }
  | ({ event: 'trace_stats'; window: 'run' } & Readonly<
      Record<import('../core/response-tracing/metrics').TraceEvent, number>
    >)
  | ({ event: 'context_stats'; window: 'run' } & Readonly<
      Record<
        | 'missing_system_prompt'
        | 'static_budget_too_small'
        | 'current_message_too_large'
        | 'photo_unavailable'
        | 'photo_multiple'
        | 'internal_error'
        | 'cancelled'
        | 'unavailable'
        | 'deadline_exceeded',
        number
      >
    >)
  | { event: 'router_stats'; window: 'run'; senderUnknown: number }
  | {
      event: 'get_weather';
      outcome: 'loaded' | 'cached' | 'shared' | 'denied' | 'unavailable' | 'limit';
      durationMs: number;
    }
  | {
      event: 'web_search';
      provider: 'serper' | 'tavily';
      mode?: import('../web-search/types').SearchKind;
      depth?: 'basic' | 'advanced';
      outcome: 'ok' | 'empty' | 'quota' | 'unavailable';
      durationMs: number;
    }
  | {
      event: 'task_choice';
      attempt: 1 | 2;
      outcome: import('../core/agent-loop/task-choice').TaskChoiceOutcome;
    }
  | {
      event: 'group_address';
      outcome: import('../core/message-router/group-reply-gate').AddressOutcome;
    }
  | { event: 'llm_admission'; outcome: import('../core/llm-admission').LlmAdmissionEvent }
  | ({ event: 'persona_reply' } & import('../contracts/persona-reply').WordingMeasurement)
  | {
      event: 'router_silence';
      reason: 'reply_other' | 'reply_unknown' | 'mention_flood';
      count: number;
    }
  | {
      event: 'profile_update_stats';
      messages: number;
      attempts: number;
      recorded: number;
      outcome: 'processed' | 'discarded';
    }
  | {
      event: 'queue_storage';
      stage: 'check' | 'renew' | 'maintenance' | 'dispatch' | 'finish' | 'release';
      reason: 'busy' | 'locked' | 'corrupt' | 'io' | 'lost_ownership' | 'storage_failed';
      outcome: 'waiting' | 'recovered' | 'stopped';
      durationMs: number;
    }
  | ({ event: 'queue_stats'; window: 'run' } & import('../storage/queue-types').QueueStats)
  | { event: 'cabinet_readiness'; state: import('../contracts/cabinet-bot').CabinetReadiness }
  | {
      event: 'cabinet_listener';
      state: 'ready' | 'directory_missing' | 'occupied' | 'permission' | 'unavailable';
    }
  | { event: 'config_loaded' }
  | { event: 'application_ready' | 'application_stopped' | 'prompt_initialized' | 'chat_resolved' }
  | { event: 'application_failed'; reason: ApplicationFailure }
  | { event: 'config_invalid'; code: ConfigErrorCode; parameters: readonly ConfigParameter[] }
  | { event: 'component_error'; category: ErrorCategory };

export interface SafeLogger {
  event(event: LogEvent, level?: EventLevel): void;
  componentError(error: unknown): void;
  debugText(text: string): void;
  debugError(error: unknown): void;
}
