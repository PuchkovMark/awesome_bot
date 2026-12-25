import {
  delegationIncompleteReasons,
  operationCatalog,
  searchDenials,
} from '../contracts/reply-diagnostics';
import { isModelRole, isModelTraceId, modelEffort } from '../contracts/model-profile';
import { isAgentErrorCode } from '../core/agent-loop/errors';
import { mediaOperations, mediaSources, mediaOutcomes } from '../contracts/media-activity';
import { imageIssues, imageSizeStages } from '../contracts/image-generation';
import { passportSections } from '../contracts/chat-passport';
import { requireInput } from './validation';
import { StorageError } from './errors';
import type { TracePayload } from './trace-types';
export const traceRows = [
  'complete',
  'document_upload_failed',
  'unusable_response',
  'unsuccessful',
  'llm_wait_timeout',
  'llm_provider_paused',
  'queue_full',
  'quota_exhausted',
  'token_budget_exhausted',
  'context_limit',
  'current_message_too_large',
  'photo_unavailable',
  'photo_multiple',
  'photo_not_disclosed',
  'static_budget_too_small',
  'trace_write_failed',
  'silent_outcome',
  'invalid_route',
] as const;
function plain(
  value: unknown,
  keys: readonly string[],
  optional: readonly string[] = [],
): Record<string, unknown> {
  requireInput(
    value !== null &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      Object.getPrototypeOf(value) === Object.prototype,
  );
  const descriptors = Object.getOwnPropertyDescriptors(value);
  requireInput(
    Reflect.ownKeys(descriptors).every(
      (k) =>
        typeof k === 'string' &&
        (keys.includes(k) || optional.includes(k)) &&
        'value' in descriptors[k]!,
    ),
  );
  requireInput(keys.every((k) => Object.hasOwn(descriptors, k)));
  return value as Record<string, unknown>;
}
function num(v: unknown) {
  requireInput(
    typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= Number.MAX_SAFE_INTEGER,
  );
}
function text(v: unknown, max = 1024) {
  requireInput(typeof v === 'string' && v.length > 0 && Buffer.byteLength(v, 'utf8') <= max);
}
function one(v: unknown, values: readonly unknown[]) {
  requireInput(values.includes(v));
}
function list(v: unknown, max: number, fn: (v: unknown) => void) {
  requireInput(Array.isArray(v) && Object.getPrototypeOf(v) === Array.prototype && v.length <= max);
  requireInput(
    Reflect.ownKeys(v).every(
      (k) =>
        k === 'length' ||
        (typeof k === 'string' && /^(0|[1-9][0-9]*)$/.test(k) && Number(k) < v.length),
    ),
  );
  for (let i = 0; i < v.length; i++) {
    const d = Object.getOwnPropertyDescriptor(v, String(i));
    requireInput(d && 'value' in d);
    fn(d.value);
  }
}
export function validateTrace(value: unknown): asserts value is TracePayload {
  const p = plain(
    value,
    [
      'model',
      'prompt',
      'context',
      'summary',
      'route',
      'resultKind',
      'preparationFailure',
      'publication',
      'degraded',
      'degradation',
      'tools',
    ],
    ['disclosure', 'contextRecovery', 'contextRecoveryCause', 'media', 'diagnostics'],
  );
  if (p.diagnostics !== undefined) validateDiagnostics(p.diagnostics);
  if (p.media !== undefined)
    list(p.media, 96, (value) => {
      const event = plain(
        value,
        ['operation', 'outcome'],
        ['source', 'durationMs', 'imageIssue', 'httpStatus', 'imageSize'],
      );
      one(event.operation, mediaOperations);
      one(event.outcome, mediaOutcomes);
      if (event.source !== undefined) one(event.source, mediaSources);
      if (event.durationMs !== undefined) num(event.durationMs);
      if (event.imageSize !== undefined) {
        requireInput(event.operation === 'image_result' && event.imageIssue === 'size');
        const size = plain(event.imageSize, ['stage', 'limit'], ['bytes']);
        one(size.stage, imageSizeStages);
        requireInput(
          typeof size.limit === 'number' && Number.isSafeInteger(size.limit) && size.limit > 0,
        );
        if (size.bytes !== undefined)
          requireInput(
            typeof size.bytes === 'number' &&
              Number.isSafeInteger(size.bytes) &&
              size.bytes > size.limit,
          );
      }
      if (event.imageIssue !== undefined || event.httpStatus !== undefined) {
        requireInput(event.operation === 'image_result');
        if (event.imageIssue !== undefined) one(event.imageIssue, imageIssues);
        if (event.httpStatus !== undefined)
          requireInput(
            typeof event.httpStatus === 'number' &&
              Number.isInteger(event.httpStatus) &&
              event.httpStatus >= 100 &&
              event.httpStatus <= 599,
          );
      }
    });
  if (Object.hasOwn(p, 'contextRecoveryCause'))
    one(p.contextRecoveryCause, ['provider', 'tool', 'admission']);
  if (Object.hasOwn(p, 'contextRecovery')) requireInput(p.contextRecovery === true);
  if (Object.hasOwn(p, 'disclosure')) {
    const disclosure = plain(p.disclosure, ['version', 'allowed']);
    requireInput(typeof disclosure.allowed === 'boolean');
    if (disclosure.version !== null)
      requireInput(Number.isSafeInteger(disclosure.version) && (disclosure.version as number) > 0);
    if (disclosure.allowed) requireInput(disclosure.version !== null);
  }
  const model = plain(p.model, ['name', 'invoked']);
  if (model.name !== null) text(model.name);
  one(model.invoked, ['no', 'possible', 'yes']);
  one(p.resultKind, [
    null,
    'complete',
    'incomplete',
    'refused',
    'empty',
    'rate_limit',
    'llm_wait_timeout',
    'llm_provider_paused',
    'quota_exhausted',
    'token_budget_exhausted',
    'context_limit',
    'initiative_budget_exhausted',
    'tools_not_supported',
    'step_limit',
    'cancelled',
    'deadline_exceeded',
    'attempt_limit',
    'error',
    'completed',
    'failed',
    'interrupted',
    'expired',
    'message_missing',
  ]);
  one(p.preparationFailure, [
    null,
    'missing_system_prompt',
    'static_budget_too_small',
    'current_message_too_large',
    'photo_unavailable',
    'photo_multiple',
    'photo_not_disclosed',
    'internal_error',
  ]);
  requireInput(typeof p.degraded === 'boolean');
  one(p.degradation, ['none', 'write_failed', 'size_exceeded', 'legacy_metadata_missing']);
  const pub = plain(
    p.publication,
    ['rowId', 'tableVersion', 'reaction', 'status', 'reason'],
    ['addressing', 'feedback'],
  );
  if (pub.feedback !== undefined)
    one(pub.feedback, [
      'complete',
      'empty',
      'incomplete',
      'refused',
      'error',
      'guard',
      'unavailable',
    ]);
  if (pub.addressing !== undefined)
    one(pub.addressing, ['reply', 'mention', 'fallback_mention', 'clarification']);
  one(pub.rowId, traceRows);
  one(pub.tableVersion, [1]);
  one(pub.reaction, ['answer', 'notice', 'silence']);
  one(pub.status, ['pending_checks', 'allowed', 'suppressed', 'delivered', 'failed', 'unknown']);
  one(pub.reason, [
    'none',
    'no_port',
    'guard',
    'tool_source_unavailable',
    'response_mode',
    'no_reply',
    'reply_unavailable',
    'reply_mismatch',
    'notice_period',
    'response_rate',
    'trace_write_failed',
    'author_label_disclosure',
    'address_preference_changed',
    'publication_failed',
    'journal_failed',
    'partial_delivery',
    'initiative_mode',
    'initiative_pause',
    'initiative_quiet_hours',
    'initiative_other_bot',
    'initiative_sensitive',
    'initiative_answered',
    'initiative_source',
    'initiative_flood',
    'initiative_quota',
    'initiative_rate',
    'initiative_expired',
  ]);
  if (p.route !== null) {
    const r = plain(p.route, ['kind', 'mode', 'isGroupChat'], ['cause']);
    one(r.kind, ['direct_message', 'mention', 'reply', 'name', 'initiative']);
    one(r.mode, ['normal', 'active']);
    requireInput(typeof r.isGroupChat === 'boolean');
    if (r.kind === 'initiative') {
      requireInput(r.mode === 'active' && r.isGroupChat === true);
      one(r.cause, ['help', 'free_mention', 'unanswered', 'group_reply_gate']);
    } else requireInput(!Object.hasOwn(r, 'cause'));
  }
  if (p.prompt !== null) {
    const v = plain(p.prompt, ['area', 'kind', 'key', 'version']);
    one(v.area, ['global']);
    one(v.kind, ['system_prompt']);
    text(v.key);
    num(v.version);
  }
  if (p.context !== null) {
    const c = plain(
      p.context,
      [
        'version',
        'cutoffId',
        'messageIds',
        'layerBytes',
        'estimatedTokens',
        'scanned',
        'historyTruncated',
        'reply',
        'absentLayers',
      ],
      ['passport', 'summaries', 'persona'],
    );
    if (Object.hasOwn(c, 'persona')) {
      const persona = plain(c.persona, ['version', 'bytes']);
      const version = plain(
        persona.version,
        ['area', 'kind', 'key', 'version'],
        ['chatId', 'generation'],
      );
      one(version.area, ['global', 'local']);
      one(version.kind, ['persona']);
      text(version.key);
      requireInput(
        typeof version.version === 'number' &&
          Number.isSafeInteger(version.version) &&
          version.version > 0,
      );
      requireInput(
        typeof persona.bytes === 'number' &&
          Number.isSafeInteger(persona.bytes) &&
          persona.bytes > 0,
      );
      if (version.area === 'local') {
        text(version.chatId);
        requireInput(
          typeof version.generation === 'number' &&
            Number.isSafeInteger(version.generation) &&
            version.generation > 0,
        );
      } else
        requireInput(!Object.hasOwn(version, 'chatId') && !Object.hasOwn(version, 'generation'));
    }
    if (Object.hasOwn(c, 'summaries'))
      list(c.summaries, 4, (value) => {
        const s = plain(value, ['level', 'id', 'bytes']);
        one(s.level, ['day', 'rolling']);
        num(s.id);
        num(s.bytes);
      });
    if (Object.hasOwn(c, 'passport')) {
      const passport = plain(c.passport, ['sections', 'estimatedTokens']);
      list(passport.sections, passportSections.length, (section) => one(section, passportSections));
      requireInput(
        typeof passport.estimatedTokens === 'number' &&
          Number.isInteger(passport.estimatedTokens) &&
          passport.estimatedTokens > 0 &&
          passport.estimatedTokens <= 1024,
      );
    }
    const v = plain(c.version, ['area', 'kind', 'key', 'version']);
    one(v.area, ['global']);
    one(v.kind, ['system_prompt']);
    text(v.key);
    num(v.version);
    num(c.cutoffId);
    list(c.messageIds, 4096, num);
    const bytes = plain(c.layerBytes, ['system', 'environment', 'messages']);
    Object.values(bytes).forEach(num);
    num(c.estimatedTokens);
    num(c.scanned);
    requireInput(typeof c.historyTruncated === 'boolean');
    one(c.reply, ['none', 'included', 'truncated', 'unavailable']);
    list(c.absentLayers, 8, (v) =>
      one(v, [
        'persona',
        'passport',
        'profiles',
        'memory',
        'summaries',
        'summary',
        'trace',
        'tracing',
      ]),
    );
  }
  if (p.summary !== null) {
    const s = plain(
      p.summary,
      ['steps', 'attempts', 'attemptsPerStep', 'durationMs', 'usage'],
      ['responseRecovery', 'errorCode', 'mixedToolCalls'],
    );
    if (Object.hasOwn(s, 'errorCode')) requireInput(isAgentErrorCode(s.errorCode));
    if (Object.hasOwn(s, 'mixedToolCalls')) requireInput(s.mixedToolCalls === true);
    if (s.responseRecovery !== undefined) {
      const r = plain(s.responseRecovery, ['stop', 'outcome', 'pages']);
      one(r.stop, ['length', 'spent', 'stop', 'empty', 'context']);
      one(r.outcome, ['recovered', 'partial', 'stopped']);
      num(r.pages);
    }
    num(s.steps);
    num(s.attempts);
    num(s.durationMs);
    list(s.attemptsPerStep, 64, num);
    const u = plain(s.usage, ['input', 'output']);
    for (const x of Object.values(u)) {
      const t = plain(x, ['knownTokens', 'unknownAttempts', 'overflowed']);
      if (t.knownTokens !== null) num(t.knownTokens);
      num(t.unknownAttempts);
      requireInput(typeof t.overflowed === 'boolean');
    }
  }
  list(p.tools, 1024, (x) => {
    const t = plain(x, ['name', 'outcome', 'bytes', 'durationMs'], ['searchDenial']);
    if (Object.hasOwn(t, 'searchDenial')) {
      one(t.name, ['web_search', 'serper_search', 'tavily_search']);
      requireInput(t.outcome === 'denied');
      one(t.searchDenial, searchDenials);
    }
    text(t.name, 128);
    requireInput(/^[a-zA-Z0-9_.-]+$/.test(t.name as string));
    one(t.outcome, ['success', 'failed', 'denied']);
    num(t.bytes);
    num(t.durationMs);
  });
}
export function encodeTrace(value: unknown, max: number): string {
  validateTrace(value);
  const json = JSON.stringify(value);
  if (Buffer.byteLength(json, 'utf8') > max) throw new StorageError('limit_exceeded');
  return json;
}

function validateDiagnostics(value: unknown) {
  const d = plain(
    value,
    [
      'version',
      'waitMs',
      'assessmentMs',
      'preparationMs',
      'modelMs',
      'dropped',
      'parts',
      'topic',
      'attempts',
      'calls',
    ],
    ['review', 'delegation', 'wordingMs', 'deliveryMs'],
  );
  if (d.review !== undefined) one(d.review, ['kept', 'changed', 'clarified', 'held']);
  const count = (x: unknown) =>
    requireInput(typeof x === 'number' && Number.isSafeInteger(x) && x >= 0);
  if (d.wordingMs !== undefined) count(d.wordingMs);
  if (d.deliveryMs !== undefined) count(d.deliveryMs);
  const optional = (x: unknown) => {
    if (x !== null) count(x);
  };
  one(d.version, [1]);
  for (const key of ['waitMs', 'modelMs', 'dropped', 'parts']) count(d[key]);
  optional(d.assessmentMs);
  optional(d.preparationMs);
  one(d.topic, ['none', 'pending', 'confirmed', 'unavailable']);
  if (d.delegation !== undefined)
    list(d.delegation, 2, (item) => {
      const r = plain(
        item,
        [
          'state',
          'attempts',
          'estimated',
          'method',
          'confirmed',
          'unknown',
          'citations',
          'consulted',
        ],
        [
          'incompleteReason',
          'model',
          'compactions',
          'durationMs',
          'confirmedOutput',
          'unknownOutput',
          'fallbackReason',
        ],
      );
      if (r.model !== undefined) one(r.model, ['hy4-flash', 'deepseek-v4.1-flash']);
      if (r.compactions !== undefined) count(r.compactions);
      if (r.durationMs !== undefined) count(r.durationMs);
      if (r.confirmedOutput !== undefined) count(r.confirmedOutput);
      if (r.unknownOutput !== undefined) count(r.unknownOutput);
      if (r.fallbackReason !== undefined)
        one(r.fallbackReason, ['uncalibrated', 'outside_calibration', 'unsupported']);
      one(r.state, ['denied', 'limit', 'unavailable', 'cancelled', 'complete', 'incomplete']);
      if (r.incompleteReason !== undefined) {
        requireInput(r.state === 'incomplete');
        one(r.incompleteReason, delegationIncompleteReasons);
      }
      one(r.method, ['bytes', 'local', 'mixed']);
      for (const key of ['attempts', 'estimated', 'confirmed', 'unknown', 'citations'])
        count(r[key]);
      requireInput(typeof r.consulted === 'boolean');
    });
  list(d.attempts, 32, (item) => {
    const r = plain(
      item,
      ['attempt', 'step', 'available', 'issued', 'opened', 'phase', 'retained'],
      [
        'memory',
        'restricted',
        'noRoom',
        'durationMs',
        'outputTokens',
        'reasoningTokens',
        'trace',
        'inputTokens',
        'cachedInputTokens',
      ],
    );
    if (r.durationMs !== undefined) count(r.durationMs);
    if (r.trace !== undefined) {
      const { traceId, role, effort } = plain(r.trace, ['traceId', 'role', 'effort']);
      requireInput(isModelTraceId(traceId) && isModelRole(role) && effort === modelEffort[role]);
    }
    if (r.inputTokens !== undefined) count(r.inputTokens);
    if (r.cachedInputTokens !== undefined) {
      count(r.cachedInputTokens);
      requireInput(Number(r.cachedInputTokens) <= Number(r.inputTokens));
    }
    if (r.outputTokens !== undefined) count(r.outputTokens);
    if (r.reasoningTokens !== undefined) {
      count(r.reasoningTokens);
      requireInput(Number(r.reasoningTokens) <= Number(r.outputTokens));
    }
    if (r.memory !== undefined)
      one(r.memory, ['card', 'checked', 'partial', 'checked_card', 'partial_card']);
    for (const key of ['restricted', 'noRoom'])
      if (r[key] !== undefined) {
        count(r[key]);
        requireInput(Number(r[key]) < 2 ** operationCatalog.length);
      }
    count(r.attempt);
    count(r.step);
    optional(r.retained);
    for (const key of ['available', 'issued', 'opened']) {
      const mask = r[key];
      count(mask);
      requireInput(Number(mask) < 2 ** operationCatalog.length);
    }
    one(r.phase, ['ordinary', 'finish', 'overflow']);
  });
  list(d.calls, 32, (item) => {
    const r = plain(
      item,
      ['attempt', 'ordinal', 'parent', 'name', 'outcome', 'found', 'shown', 'returned', 'repeat'],
      ['sameInput', 'newSources', 'returnedAs', 'committed', 'repeatBlocked', 'confirmation'],
    );
    if (r.sameInput !== undefined) requireInput(typeof r.sameInput === 'boolean');
    if (r.newSources !== undefined) count(r.newSources);
    if (r.committed !== undefined) requireInput(r.committed === true && r.outcome === 'success');
    if (r.repeatBlocked !== undefined)
      requireInput(r.repeatBlocked === true && r.outcome === 'success');
    if (r.confirmation !== undefined) {
      requireInput(r.name === 'create_reminder' && r.committed === true);
      one(r.confirmation, ['delivered', 'pending', 'unknown']);
    }
    if (r.returnedAs !== undefined)
      one(r.returnedAs, ['number', 'references', 'empty', 'untracked']);
    count(r.attempt);
    count(r.ordinal);
    count(r.repeat);
    optional(r.parent);
    optional(r.found);
    optional(r.shown);
    optional(r.returned);
    one(r.outcome, ['success', 'denied', 'failed']);
    one(r.name, operationCatalog);
  });
  requireInput(Buffer.byteLength(JSON.stringify(value)) <= 4096);
}
