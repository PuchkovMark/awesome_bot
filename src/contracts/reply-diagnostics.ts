export const searchDenials = [
  'invalid_arguments',
  'restricted_choice',
  'private_data',
  'access_denied',
] as const;
export type SearchDenial = (typeof searchDenials)[number];

// Стабильный порядок разрядов для версии 1. Имена из ответа провайдера не попадают в запись.
export const operationCatalog = [
  'find_tools',
  'run_code',
  'history_search',
  'history_read',
  'participant_search',
  'participant_list',
  'participant_card',
  'read_topic',
  'respond_topic',
  'respond_to',
  'command_help',
  'read_skill',
  'chat_recap',
  'clarify_recap',
  'delegate',
  'create_file',
  'read_document',
  'save_participant_profile',
  'generate_image',
  'web_search',
  'open_web_page',
  'serper_search',
  'tavily_search',
  'read_action_status',
  'list_my_reminders',
  'create_group_reminder',
  'create_reminder',
  'cancel_reminder',
  'history_period',
  'unknown',
  'participant_changes',
] as const;
export type OperationName = (typeof operationCatalog)[number];
export function knownOperation(name: string): OperationName {
  // Не меняем сохранённую 31-битную маску. Детали внешних запросов фиксирует MediaActivity.
  if (
    [
      'get_weather',
      'search_facts',
      'product_search',
      'product_compare',
      'product_details',
      'product_reviews',
      'tavily_research',
    ].includes(name)
  )
    return 'web_search';
  if (
    ['read_selection', 'history_discussion', 'read_web_sources', 'read_private_context'].includes(
      name,
    )
  )
    return 'history_read';
  if (name === 'drawing_archive') return 'history_read';
  if (name === 'chat_activity') return 'read_action_status';
  if (name === 'participant_mutes') return 'participant_list';
  if (name === 'make_meme') return 'generate_image';
  if (name === 'tavily_extract' || name === 'select_web_evidence') return 'open_web_page';
  return operationCatalog.find((key) => key === name) ?? 'unknown';
}
export function operations(names: readonly string[]) {
  return names.reduce(
    (bits, name) => bits | (1 << operationCatalog.indexOf(knownOperation(name))),
    0,
  );
}
export function operationList(mask: number) {
  return operationCatalog.filter((_, index) => (mask & (1 << index)) !== 0);
}
export interface AttemptDetails {
  readonly trace?: import('./model-profile').ModelTrace;
  readonly inputTokens?: number;
  readonly cachedInputTokens?: number;
  /** Время ожидания ответа модели, включая получение тела, либо время до отмены. */
  readonly durationMs?: number;
  readonly outputTokens?: number;
  readonly reasoningTokens?: number;
  readonly memory?: 'card' | 'checked' | 'partial' | 'checked_card' | 'partial_card';
  readonly restricted?: number;
  readonly noRoom?: number;
  readonly attempt: number;
  readonly step: number;
  readonly available: number;
  readonly issued: number;
  readonly opened: number;
  readonly phase: 'ordinary' | 'finish' | 'overflow';
  readonly retained: number | null;
}
export interface CallDetails {
  readonly sameInput?: boolean;
  readonly newSources?: number;
  readonly returnedAs?: 'number' | 'references' | 'empty' | 'untracked';
  readonly committed?: true;
  readonly repeatBlocked?: true;
  readonly confirmation?: 'delivered' | 'pending' | 'unknown';
  readonly attempt: number;
  readonly ordinal: number;
  readonly parent: number | null;
  readonly name: OperationName;
  readonly outcome: 'success' | 'failed' | 'denied';
  readonly found: number | null;
  readonly shown: number | null;
  readonly returned: number | null;
  readonly repeat: number;
}
export const delegationIncompleteReasons = [
  'invalid_format',
  'invalid_source',
  'invalid_quote',
  'reported_gap',
  'missing_material',
  'unverified_values',
  'interrupted',
  'no_result',
  'provider',
] as const;
export type DelegationIncompleteReason = (typeof delegationIncompleteReasons)[number];
export interface DelegationDetails {
  readonly incompleteReason?: DelegationIncompleteReason;
  readonly model?: 'hy4-flash' | 'deepseek-v4.1-flash';
  readonly compactions?: number;
  readonly durationMs?: number;
  readonly confirmedOutput?: number;
  readonly unknownOutput?: number;
  readonly fallbackReason?: 'uncalibrated' | 'outside_calibration' | 'unsupported';
  readonly state: 'denied' | 'limit' | 'unavailable' | 'cancelled' | 'complete' | 'incomplete';
  readonly attempts: number;
  readonly estimated: number;
  readonly method: 'bytes' | 'local' | 'mixed';
  readonly confirmed: number;
  readonly unknown: number;
  readonly citations: number;
  readonly consulted: boolean;
}
export interface ReplyDiagnostics {
  readonly delegation?: readonly DelegationDetails[];
  readonly review?: 'kept' | 'changed' | 'clarified' | 'held';
  readonly version: 1;
  readonly waitMs: number;
  readonly assessmentMs: number | null;
  readonly preparationMs: number | null;
  readonly modelMs: number;
  /** Оформление на выходе и вызов адаптера, миллисекунды. Старые записи без разбивки. */
  readonly wordingMs?: number;
  readonly deliveryMs?: number;
  readonly dropped: number;
  readonly parts: number;
  readonly topic: 'none' | 'pending' | 'confirmed' | 'unavailable';
  readonly attempts: readonly AttemptDetails[];
  readonly calls: readonly CallDetails[];
}
export function briefDiagnostics(d: ReplyDiagnostics): ReplyDiagnostics {
  return { ...d, dropped: d.dropped + d.calls.length + d.attempts.length, attempts: [], calls: [] };
}
export function fitDiagnostics(d: ReplyDiagnostics): ReplyDiagnostics {
  const calls = d.calls.slice(-32),
    attempts = d.attempts.slice(-32);
  const value = {
    ...d,
    calls,
    attempts,
    dropped: d.dropped + d.calls.length - calls.length + d.attempts.length - attempts.length,
  };
  while (Buffer.byteLength(JSON.stringify(value)) > 4096) {
    if (!calls.length && !attempts.length) return briefDiagnostics(d);
    if (calls.length >= attempts.length) calls.shift();
    else attempts.shift();
    value.dropped++;
  }
  return value;
}
