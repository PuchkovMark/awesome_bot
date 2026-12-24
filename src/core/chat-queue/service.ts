import type { BeginTool, ToolActor } from '../../contracts/tool-activity';
import { replyObserver, type ReplyObserver } from '../response-tracing/reply-observer';
import { taskSummary } from '../agent-loop/summary';
import type { TokenReservation } from '../../storage/token-budget-store';
import { publicationRow } from '../message-router/publication';
import { initialTrace } from '../../storage/trace-store';
import type { TracePayload } from '../../storage/trace-types';
import { traceConfig } from '../response-tracing/config';
import { createTraceMetrics } from '../response-tracing/metrics';
import { StorageError } from '../../storage/errors';
import { randomUUID } from 'node:crypto';
import { queueBackend } from '../../storage/queue-registry';
import { noticeBackend } from '../../storage/notice-store';
import type { ResponsePublicationBudget, QueueWork } from '../../storage/queue-types';
import { QueueError } from './errors';
import { queueConfig } from './validation';
import type {
  ChatQueue,
  ChatQueueOptions,
  QueueOutcome,
  QueueStats,
  QueueCompletion,
  ReceivedInput,
} from './types';
import { chatLimits } from '../chat-limits/config';
import { responseRateConfig } from '../chat-limits/response-rate-config';
import type { LlmRecovery } from '../llm-recovery';
import type { ChatId, ConnectionScope } from '../../contracts/index';
const outcomes = new Set<unknown>([
  'completed',
  'failed',
  'rate_limit',
  'interrupted',
  'expired',
  'message_missing',
  'deadline_exceeded',
]);
const HISTORY_MAINTENANCE_INTERVAL = 60_000;
type QueueStorageEvent = Extract<import('../../logger/types').LogEvent, { event: 'queue_storage' }>;
interface Task {
  pending?: { outcome: QueueOutcome; completion?: QueueCompletion };
  cleanup?: () => void;
  stoppingWork?: boolean;
  observer?: ReplyObserver;
  trace: TracePayload;
  startedAt: number;
  deadline: number;
  work: QueueWork;
  controller: AbortController;
  timer: ReturnType<typeof setTimeout>;
  done: boolean;
  publishing: boolean;
  publicationOriginalOnly?: boolean;
  initiativeDenial?: import('../../storage/queue-types').InitiativeDenial;
}
function previousTaskTrace(work: QueueWork) {
  return work.longTurn === undefined ? undefined : work.previousTrace;
}
function safeFailure(error: unknown): QueueError {
  // Не читать произвольные свойства ошибок внедрённого обработчика.
  if (error instanceof QueueError) return error;
  if (error instanceof StorageError) {
    if (error.code === 'queue_lost_ownership') return new QueueError('lost_ownership');
    if (error.code === 'queue_owned') return new QueueError('owned');
    if (['invalid_input', 'stale_scope', 'uncertain_connection'].includes(error.code))
      return new QueueError('invalid_input');
  }
  return new QueueError('storage_failed');
}
export function createChatQueue(options: ChatQueueOptions): ChatQueue {
  if (!options || typeof options.handler !== 'function') throw new QueueError('invalid_input');
  const config = queueConfig(options.config);
  const limits =
    options.limits === undefined && !options.autonomousReplies
      ? undefined
      : chatLimits(options.limits);
  const responseRate =
    options.responseRate ?? (options.autonomousReplies ? responseRateConfig() : undefined);
  const notices = responseRate ? noticeBackend(options.storage) : undefined;
  const platform = options.platform;
  if (
    platform !== undefined &&
    (typeof platform !== 'string' || !/^[a-z][a-z0-9_-]*$/u.test(platform))
  )
    throw new QueueError('invalid_input');
  if (traceConfig(options.tracing).retentionDays * 86400000 <= config.handlerTimeoutMs)
    throw new QueueError('invalid_input');
  const traceSettings = traceConfig(options.tracing);
  const traceMetrics = createTraceMetrics(options.logger);
  const backend = queueBackend(options.storage);
  let initiativeQuota: ReturnType<typeof backend.autonomousQuota> | undefined;
  let recovery: LlmRecovery | undefined;
  const readMessage = options.storage.messages.get.bind(options.storage.messages);
  const handler = options.handler;
  const log = options.logger?.event.bind(options.logger);
  let phase: 'idle' | 'running' | 'stopping' | 'stopped' | 'failed' = 'idle';
  let token = '',
    renewAt = 0,
    scheduled = false,
    stopDeadline = Infinity;
  let tick: ReturnType<typeof setTimeout> | undefined,
    stopTimer: ReturnType<typeof setTimeout> | undefined;
  let historyCheckAt = 0,
    historyWake: ReturnType<typeof setImmediate> | undefined;
  let stopPromise: Promise<void> | undefined,
    resolveStop: (() => void) | undefined,
    rejectStop: ((error: QueueError) => void) | undefined;
  let failure: QueueError | undefined;
  let leaseUntil = 0;
  let waiting: { stage: QueueStorageEvent['stage']; since: number } | undefined;
  function report(
    stage: QueueStorageEvent['stage'],
    reason: QueueStorageEvent['reason'],
    outcome: QueueStorageEvent['outcome'],
  ) {
    const durationMs = waiting ? Math.max(0, Math.round(performance.now() - waiting.since)) : 0;
    try {
      log?.(
        { event: 'queue_storage', stage, reason, outcome, durationMs },
        outcome === 'stopped' ? 'error' : outcome === 'waiting' ? 'warn' : 'info',
      );
    } catch {
      // Отказ диагностики не влияет на владение.
    }
  }
  function defer(error: unknown, stage: QueueStorageEvent['stage']) {
    if (
      !(error instanceof StorageError) ||
      error.failure !== 'busy' ||
      Date.now() >= leaseUntil ||
      performance.now() >= stopDeadline
    )
      return false;
    if (!waiting) {
      waiting = { stage, since: performance.now() };
      report(stage, 'busy', 'waiting');
    }
    return true;
  }
  const lifetime = new AbortController();
  const tasks = new Map<number, Task>();
  const receivedInputs = new Map<
    ReceivedInput,
    {
      chatId: ChatId;
      scope: ConnectionScope | undefined;
      current: () => boolean;
    }
  >();
  let clearInputListener: (() => void) | undefined;
  const counters = {
    depthQueued: 0,
    depthRunning: 0,
    waitCount: 0,
    waitTotalMs: 0,
    waitMaxMs: 0,
    rejected: 0,
    expired: 0,
    interrupted: 0,
  };
  const add = (a: number, b: number) => Math.min(Number.MAX_SAFE_INTEGER, a + b);
  function wait(ms: number) {
    counters.waitCount = add(counters.waitCount, 1);
    counters.waitTotalMs = add(counters.waitTotalMs, ms);
    counters.waitMaxMs = Math.max(counters.waitMaxMs, ms);
  }
  function emit() {
    Object.assign(counters, backend.depth(token));
    try {
      log?.({ event: 'queue_stats', window: 'run', ...counters }, 'info');
    } catch {
      /* Диагностика не меняет обработку. */
    }
  }
  function clearTimers() {
    clearInputListener?.();
    clearInputListener = undefined;
    clearImmediate(historyWake);
    historyWake = undefined;
    clearTimeout(tick);
    tick = undefined;
    clearTimeout(stopTimer);
    stopTimer = undefined;
  }
  function fault(error: unknown, stage: QueueStorageEvent['stage'] = 'check') {
    if (phase === 'failed' || phase === 'stopped') return;
    failure = safeFailure(error);
    report(
      stage,
      failure.code === 'lost_ownership'
        ? 'lost_ownership'
        : (error instanceof StorageError && error.failure) || 'storage_failed',
      'stopped',
    );
    phase = 'failed';
    lifetime.abort();
    clearTimers();
    for (const task of tasks.values()) {
      task.done = true;
      clearTimeout(task.timer);
      task.controller.abort();
    }
    tasks.clear();
    receivedInputs.clear();
    rejectStop?.(failure);
  }
  function completeStop() {
    if (phase !== 'stopping' || tasks.size || receivedInputs.size) return;
    try {
      emit();
      backend.release(token);
      if (waiting) {
        report(waiting.stage, 'busy', 'recovered');
        waiting = undefined;
      }
      phase = 'stopped';
      clearTimers();
      resolveStop?.();
    } catch (error) {
      if (!defer(error, 'release')) fault(error, 'release');
    }
  }
  function schedule() {
    if (scheduled || waiting || phase !== 'running') return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      if (phase === 'running' && !waiting) pump();
    });
  }
  function releaseTask(task: Task) {
    task.done = true;
    clearTimeout(task.timer);
    task.controller.abort();
    tasks.delete(task.work.id);
    if (phase === 'stopping') completeStop();
    else schedule();
  }
  function resumeLongTask(task: Task) {
    return backend.resumeLongTask(
      token,
      task.work,
      task.observer && {
        ...task.trace,
        diagnostics: task.observer.finish(false),
      },
    );
  }
  function resumeDurable(task: Task) {
    return (
      resumeLongTask(task) ||
      backend.resumeImage(token, task.work) ||
      backend.resumeDocument(token, task.work) ||
      backend.resumeRecap(token, task.work)
    );
  }
  function stopTask(task: Task) {
    delete task.stoppingWork;
    try {
      if (task.publishing || resumeDurable(task)) releaseTask(task);
    } catch (error) {
      if (defer(error, 'release')) task.stoppingWork = true;
      else fault(error, 'release');
    }
  }
  function finishPublication(task: Task, cleanup: () => void) {
    if (task.done) return;
    try {
      cleanup();
      releaseTask(task);
    } catch (error) {
      if (defer(error, 'release')) task.cleanup = cleanup;
      else fault(error, 'release');
    }
  }
  function finish(task: Task, outcome: QueueOutcome, completion?: QueueCompletion) {
    if (task.done) return;
    if (task.publishing) {
      finishPublication(
        task,
        task.cleanup ??
          (() => {
            if (
              !backend.continueImagePublication(token, task.work) &&
              !backend.continueDocumentPublication(token, task.work)
            )
              backend.continuePublication(token, task.work);
          }),
      );
      return;
    }
    // Запоздалое разрешение promise не отменяет уже принятую отмену.
    if (task.pending && outcome !== 'interrupted' && outcome !== 'deadline_exceeded') return;
    delete task.pending;
    const now = performance.now();
    if (outcome !== 'interrupted') {
      if (phase === 'stopping' && now >= stopDeadline && stopDeadline <= task.deadline)
        outcome = 'interrupted';
      else if (now >= task.deadline) outcome = 'deadline_exceeded';
    }
    if (outcome === 'interrupted' || now >= task.deadline) task.controller.abort();
    try {
      if (
        (completion?.resumeLongTask ||
          completion?.resumeRecap ||
          completion?.resumeDocument ||
          outcome === 'deadline_exceeded' ||
          (outcome === 'interrupted' && phase === 'stopping')) &&
        resumeDurable(task)
      ) {
        releaseTask(task);
        return;
      }
      if (
        outcome === 'completed' &&
        !task.work.authorCheck &&
        backend.awaitingAuthor(token, task.work) &&
        backend.valid(token, task.work)
      ) {
        // Для обычного готового ответа нет сохранённого раздела, дождёмся
        // решения автора без перезапуска уже оплаченного вызова.
        task.pending = { outcome, ...(completion && { completion }) };
        return;
      }
      const contextNotice = completion?.result?.kind === 'context_limit';
      const recovered = completion?.result?.contextRecovery === true;
      const originalOnly = contextNotice || recovered || completion?.photoRevoked === true;
      const actual = backend.valid(token, task.work, originalOnly) ? outcome : 'interrupted';
      const relevant = completion?.outcome === actual ? completion : undefined;
      const initiativeDenial =
        completion?.initiativeDenial ??
        task.initiativeDenial ??
        (task.work.route?.kind === 'initiative'
          ? backend.checkInitiativePublication(token, task.work)
          : undefined);
      const publicationKind = relevant?.preparationFailure ?? relevant?.result?.kind ?? actual;
      const canPublish =
        !!options.onSettled &&
        !initiativeDenial &&
        actual !== 'interrupted' &&
        actual !== 'expired' &&
        actual !== 'message_missing' &&
        phase === 'running' &&
        performance.now() < task.deadline;
      task.trace = {
        ...task.trace,
        publication: {
          rowId: publicationRow(task.work.route, { kind: publicationKind }),
          tableVersion: 1,
          reaction: 'silence',
          status: canPublish ? 'pending_checks' : 'suppressed',
          reason:
            initiativeDenial ??
            (canPublish
              ? 'none'
              : options.onSettled
                ? (relevant?.interruptionReason ?? 'guard')
                : 'no_port'),
        },
      };
      const committed = backend.finish(
        token,
        task.work,
        actual,
        {
          ...task.trace,
          ...(task.observer && { diagnostics: task.observer.finish(!!completion?.topicReceipt) }),
          preparationFailure: completion?.preparationFailure ?? task.trace.preparationFailure,
          resultKind: completion?.result?.kind ?? task.trace.resultKind,
          summary: completion?.result?.summary
            ? taskSummary(previousTaskTrace(task.work)?.summary, completion.result.summary)
            : task.trace.summary,
          ...(completion?.result?.contextRecovery && { contextRecovery: true }),
        },
        {
          processingMs: Math.max(0, Math.round(now - task.startedAt)),
          quotaDenied: relevant?.result?.kind === 'quota_exhausted',
          queueFull: relevant?.queueFull === true,
        },
      );
      if (committed === 'completed' && relevant?.queueFull)
        counters.rejected = add(counters.rejected, 1);
      if (committed === 'interrupted') counters.interrupted = add(counters.interrupted, 1);
      // После фиксации нельзя повторять завершение из-за отказа счётчиков.
      try {
        emit();
      } catch (error) {
        if (!defer(error, 'maintenance')) {
          fault(error, 'maintenance');
          return;
        }
      }
      if (
        options.onSettled &&
        !initiativeDenial &&
        committed &&
        committed !== 'interrupted' &&
        committed !== 'expired' &&
        committed !== 'message_missing' &&
        phase === 'running' &&
        performance.now() < task.deadline
      ) {
        task.publishing = true;
        task.publicationOriginalOnly = originalOnly;
        const isCurrent = () => {
          if (task.done || phase !== 'running' || performance.now() >= task.deadline) return false;
          try {
            return (
              (relevant?.recapSources?.current() ?? true) &&
              (relevant?.photoAccess !== undefined ||
                originalOnly ||
                (relevant?.toolResultsCurrent?.() ?? true)) &&
              backend.publicationValid(token, task.work, originalOnly)
            );
          } catch {
            return false;
          }
        };
        const settled =
          completion && committed === completion.outcome ? completion : { outcome: committed };
        const accepted =
          recovered || contextNotice
            ? {
                ...settled,
                toolResultsCurrent: () =>
                  backend.publicationValid(token, task.work) &&
                  (relevant?.toolResultsCurrent?.() ?? true),
              }
            : settled;
        void Promise.resolve()
          .then(() => {
            if (isCurrent())
              return options.onSettled!(
                {
                  jobId: task.work.id,
                  scope: task.work.scope,
                  messageId: task.work.messageId,
                  route: task.work.route,
                  signal: task.controller.signal,
                  deadline: task.deadline,
                  isCurrent,
                  ...(task.work.route?.isGroupChat &&
                    task.work.route.kind !== 'initiative' && {
                      admitFeedback: (allow, ids, reservation) =>
                        backend.admitModelAttempt(
                          token,
                          task.work,
                          limits,
                          () => isCurrent() && allow(),
                          Date.now,
                          ids,
                          responseRate,
                          reservation,
                          'consume',
                          true,
                        ),
                    }),
                  ...(task.work.followupQuestionId && {
                    followupQuestionId: task.work.followupQuestionId,
                  }),
                },
                accepted,
              );
          })
          .catch(() => {})
          .finally(() => {
            finishPublication(task, () => {
              if (accepted.generatedPhoto) backend.continueImagePublication(token, task.work);
              else if (accepted.durableDocument)
                backend.continueDocumentPublication(token, task.work);
              else if (accepted.durableRecap) backend.continuePublication(token, task.work);
            });
          });
      } else releaseTask(task);
    } catch (error) {
      if (defer(error, 'finish')) {
        task.pending = { outcome, ...(completion && { completion }) };
        return;
      }
      task.controller.abort();
      fault(error, 'finish');
    }
  }
  function launch(work: QueueWork) {
    wait(Math.max(0, Date.now() - work.receivedAt));
    const controller = new AbortController();
    const startedAt = performance.now();
    const task: Task = {
      ...(work.route && {
        observer: replyObserver(
          Math.max(0, Date.now() - work.receivedAt - (work.assessmentMs ?? 0)),
          work.assessmentMs ?? null,
          work.route.isGroupChat ? 'group' : 'delegation',
          previousTaskTrace(work)?.diagnostics,
        ),
      }),
      trace: work.previousTrace ?? initialTrace(work.route),
      startedAt,
      deadline: startedAt + config.handlerTimeoutMs,
      work,
      controller,
      done: false,
      publishing: false,
      timer: setTimeout(() => finish(task, 'deadline_exceeded'), config.handlerTimeoutMs),
    };
    tasks.set(work.id, task);
    const running = () =>
      !task.done &&
      phase === 'running' &&
      !controller.signal.aborted &&
      performance.now() < task.deadline;
    const isCurrent = () => {
      if (!running()) return false;
      try {
        return backend.valid(token, work);
      } catch {
        return false;
      }
    };
    void Promise.resolve()
      .then(async () => {
        if (task.done) return;
        const message = await readMessage(work.scope, work.messageId);
        if (task.done) return;
        if (!message) {
          finish(task, 'message_missing');
          return;
        }
        if (!backend.valid(token, work)) {
          finish(task, 'interrupted');
          return;
        }
        if (work.route) {
          const settings = await options.storage.chats.get(work.scope);
          if (task.done) return;
          if (
            !settings?.enabled ||
            settings.responseMode === 'silent' ||
            !backend.valid(token, work)
          ) {
            finish(task, 'interrupted');
            return;
          }
        }
        if (work.route?.kind === 'initiative') {
          const initiativeDenial = backend.checkInitiative(token, work, limits, responseRate);
          if (initiativeDenial) {
            finish(task, 'failed', { outcome: 'failed', initiativeDenial });
            return;
          }
        }
        if (work.route && work.route.kind !== 'initiative' && options.onStarted) {
          // Сигнал задания живёт до завершения публикации, включая подготовку файла.
          try {
            options.onStarted({
              scope: work.scope,
              signal: controller.signal,
              isCurrent() {
                if (!running()) return false;
                try {
                  return task.publishing
                    ? backend.publicationValid(token, work, task.publicationOriginalOnly)
                    : backend.valid(token, work);
                } catch {
                  return false;
                }
              },
            });
          } catch {
            /* Внешняя индикация не влияет на обработку. */
          }
        }
        const activity =
          (actor: ToolActor): BeginTool =>
          (name) => {
            if (task.done) return;
            const id = backend.beginTool(token, work, actor, name);
            if (id === undefined) return;
            return (outcome) => {
              if (task.done) return;
              try {
                backend.finishTool(token, work, id, outcome);
              } catch {
                /* При потере аренды остаётся только начало. Действие не повторяем. */
              }
            };
          };
        const outcome: unknown = await handler(
          Object.freeze({
            jobId: work.id,
            ...(work.authorCheck && { authorCheck: true as const }),
            ...(work.authorReserve && { authorReserve: true as const }),
            ...(work.resumedRequest && { resumedRequest: true as const }),
            ...(work.resumingRecap && { resumingRecap: true as const }),
            ...(work.longTurn !== undefined && { longTurn: work.longTurn }),
            ...(work.standaloneTask && { standaloneTask: work.standaloneTask }),
            ...(task.observer && { observer: task.observer }),
            get deadline() {
              return task.deadline;
            },
            pauseForModel() {
              const start = performance.now();
              const remaining = task.deadline - start;
              if (task.done || remaining <= 0 || !Number.isFinite(remaining))
                throw new QueueError('invalid_input');
              clearTimeout(task.timer);
              task.deadline = Infinity;
              return () => {
                const end = performance.now();
                if (!task.done && !controller.signal.aborted) {
                  task.deadline = end + remaining;
                  task.timer = setTimeout(
                    () => finish(task, 'deadline_exceeded'),
                    Math.ceil(remaining),
                  );
                }
                return end - start;
              };
            },
            tagAttempt: (key: string, kind: 'image' | 'web') => {
              if (!task.done) backend.tagAttempt(token, work, key, kind);
            },
            toolActivity: {
              main: activity('main'),
              code: activity('code'),
              helper: activity('helper'),
            },
            observeMedia: (
              event: import('../../contracts/media-activity').MediaActivity,
              stableKey?: string,
              edit?: boolean,
            ) => {
              if (task.done || !backend.recordMediaActivity(token, work, event, stableKey, edit))
                return;
              const media = task.trace.media ?? [];
              if (media.length >= 96) return;
              const next = { ...task.trace, media: [...media, event] };
              if (backend.progress(token, work, next)) task.trace = next;
            },
            recordTrace: (update: Partial<TracePayload>) => {
              if (task.done || !backend.valid(token, work)) return;
              const next = {
                ...task.trace,
                ...update,
                ...(update.summary && {
                  summary: taskSummary(previousTaskTrace(work)?.summary, update.summary),
                }),
              };
              if (backend.progress(token, work, next)) task.trace = next;
            },
            scope: work.scope,
            messageId: work.messageId,
            signal: controller.signal,
            route: work.route,
            ...(work.followupQuestionId && { followupQuestionId: work.followupQuestionId }),
            ...(work.initiativeEvidenceId === undefined
              ? {}
              : { initiativeEvidenceId: work.initiativeEvidenceId }),
            isCurrent,
            recordMedia: (kind: 'web' | 'image') => {
              if (!task.done) backend.recordMedia(token, work, kind);
            },
            recordMetric: (
              event: import('../../contracts/chat-metrics').JobMetricEvent,
              ordinal: number,
            ) => {
              if (!task.done) backend.recordMetric(token, work, event, ordinal);
            },
            ...(limits && work.route && work.route.kind !== 'initiative'
              ? { checkRequestQuota: () => backend.checkRequestQuota(token, work, limits) }
              : {}),
            ...(work.route && work.route.kind !== 'initiative'
              ? {
                  documentQuota: {
                    reserve: () =>
                      running()
                        ? backend.reserveDocumentQuota(token, work)
                        : ({ kind: 'unavailable' } as const),
                    start: () => running() && backend.startDocumentProcessing(token, work, limits),
                    release: () => backend.releaseDocumentQuota(token, work),
                  },
                }
              : {}),
            ...((limits && work.route) ||
            responseRate ||
            options.tokenBudget ||
            backend.historyConfigured
              ? {
                  admitModelAttempt: (
                    allow: () => boolean,
                    contextIds?: readonly number[],
                    reservation?: TokenReservation,
                    finalBudget?: import('../../storage/token-budget-store').FinalBudget,
                  ) => {
                    const admission = backend.admitModelAttempt(
                      token,
                      work,
                      limits,
                      () => running() && allow() && running(),
                      Date.now,
                      contextIds,
                      responseRate,
                      reservation,
                      finalBudget,
                    );
                    if (admission === false && work.route?.kind === 'initiative' && !task.done) {
                      const denial = backend.checkInitiative(token, work, limits, responseRate);
                      if (denial) task.initiativeDenial = denial;
                    }
                    return admission;
                  },
                }
              : {}),
          }),
        );
        const completion: QueueCompletion =
          typeof outcome === 'object' &&
          outcome !== null &&
          outcomes.has((outcome as QueueCompletion).outcome)
            ? (outcome as QueueCompletion)
            : { outcome: outcomes.has(outcome) ? (outcome as QueueOutcome) : 'failed' };
        finish(task, completion.outcome, completion);
      })
      .catch(() => finish(task, 'failed'));
  }
  function pump() {
    if (phase !== 'running' && phase !== 'stopping') return;
    let stage: QueueStorageEvent['stage'] = 'check';
    try {
      leaseUntil = backend.check(token);
      if (performance.now() >= renewAt) {
        stage = 'renew';
        leaseUntil = backend.renew(token, config.leaseMs);
        stage = 'maintenance';
        if (limits) backend.pruneQuotas(token, limits, platform);
        if (responseRate) backend.pruneResponseRate(token, responseRate);
        if (options.tokenBudget) backend.pruneTokenBudget(token);
        backend.pruneMetrics(token);
        renewAt = performance.now() + config.renewIntervalMs;
      }
      stage = 'maintenance';
      for (const task of [...tasks.values()]) {
        if (task.stoppingWork) {
          stopTask(task);
          if (failure || task.stoppingWork) return;
          if (task.done) continue;
        }
        if (task.cleanup) {
          finishPublication(task, task.cleanup);
          if (!task.done) return;
        } else if (task.pending) {
          const { outcome, completion } = task.pending;
          delete task.pending;
          finish(task, outcome, completion);
          if (task.pending && backend.awaitingAuthor(token, task.work)) continue;
        } else if (
          !(task.publishing
            ? backend.publicationValid(token, task.work, task.publicationOriginalOnly)
            : backend.valid(token, task.work, task.trace.contextRecovery))
        )
          finish(task, 'interrupted');
        if (failure || task.pending || task.cleanup) return;
      }
      if (phase === 'stopping') {
        completeStop();
        return;
      }
      if (phase === 'running') {
        stage = 'dispatch';
        const expired = backend.expire(token);
        counters.expired = add(counters.expired, expired.length);
        expired.forEach(wait);
        if (options.autonomousReplies && !options.groupReplyGate)
          backend.promoteQuestions(token, config, platform);
        // Сохраняем один дополнительный допуск для короткого выбора действия.
        // Даже заполненная очередь не должна заставлять автора ждать генерации.
        if (![...tasks.values()].some((task) => task.work.authorCheck)) {
          const check = backend.take(
            token,
            [],
            platform,
            true,
            options.authorWorkControl && tasks.size > 0,
          );
          if (check) launch(check);
        }
        while (tasks.size < config.maxConcurrentChats) {
          const work = backend.take(
            token,
            [...tasks.values()].map((t) => t.work.scope.chatId),
            platform,
          );
          if (!work) break;
          launch(work);
        }
        emit();
        stage = 'maintenance';
        if (
          backend.historyConfigured &&
          historyWake === undefined &&
          performance.now() >= historyCheckAt
        )
          maintainHistory();
        if (waiting) {
          leaseUntil = backend.check(token);
          report(waiting.stage, 'busy', 'recovered');
          waiting = undefined;
        }
      }
    } catch (error) {
      if (!defer(error, stage)) fault(error, stage);
    }
  }
  function maintainHistory() {
    historyCheckAt = performance.now() + HISTORY_MAINTENANCE_INTERVAL;
    try {
      if (backend.pruneHistory(token)) {
        historyWake = setImmediate(() => {
          historyWake = undefined;
          historyCheckAt = 0;
          if (!waiting) pump();
        });
        historyWake.unref();
      }
    } catch (error) {
      // A failed batch leaves the durable boundaries in force. Retry on the next pass.
      if (error instanceof StorageError && (error.code === 'queue_lost_ownership' || error.failure))
        throw error;
    }
  }
  function armTick() {
    if (phase !== 'running' && phase !== 'stopping') return;
    tick = setTimeout(
      () => {
        tick = undefined;
        pump();
        armTick();
      },
      Math.max(1, Math.min(1000, config.renewIntervalMs)),
    );
    tick.unref();
  }
  const responseBudget: ResponsePublicationBudget | undefined =
    responseRate && notices
      ? {
          currentFlood(input) {
            if (phase !== 'running') return false;
            try {
              return backend.currentPublicationFlood(token, input);
            } catch {
              return false;
            }
          },
          start(input, isCurrent) {
            if (
              phase !== 'running' ||
              (platform !== undefined && !input.scope.chatId.startsWith(platform + ':'))
            )
              return { allowed: false, reason: 'guard' };
            try {
              return backend.startPublication(
                token,
                input,
                responseRate,
                notices,
                isCurrent,
                Date.now(),
                initiativeQuota,
              );
            } catch (error) {
              try {
                backend.check(token);
              } catch (fatal) {
                if (!defer(fatal, 'check')) fault(fatal);
              }
              throw safeFailure(error);
            }
          },
          repeatInitiative(input) {
            backend.repeatInitiative(input);
          },
          confirmInitiative(input, receipt, text, replyToMessageId, isCurrent) {
            backend.confirmInitiative(
              token,
              input,
              notices,
              receipt,
              text,
              replyToMessageId,
              isCurrent,
            );
          },
          finish(input, outcome) {
            if (phase !== 'running' && phase !== 'stopping') return;
            try {
              backend.finishPublication(token, input, outcome);
            } catch (error) {
              try {
                backend.check(token);
              } catch (fatal) {
                if (!defer(fatal, 'check')) fault(fatal);
              }
              throw safeFailure(error);
            }
          },
        }
      : undefined;
  function recoveryAction<T>(fn: (store: LlmRecovery) => T, unavailable: T, polling = false): T {
    if (!recovery || (phase !== 'running' && phase !== 'stopping')) return unavailable;
    try {
      return fn(recovery);
    } catch (error) {
      if (!polling || !defer(error, 'maintenance')) fault(error, 'maintenance');
      return unavailable;
    }
  }
  const llmRecovery: LlmRecovery = {
    availability: () =>
      phase === 'running'
        ? recoveryAction((store) => store.availability(), 'stopped', true)
        : 'stopped',
    begin: () =>
      phase === 'running' ? recoveryAction((store) => store.begin(), null, true) : null,
    finish: (permit, result) => recoveryAction((store) => store.finish(permit, result), undefined),
  };
  const service: ChatQueue = {
    ...(options.autonomousReplies ? { autonomousReplies: true } : {}),
    ...(options.llmRecovery ? { llmRecovery: Object.freeze(llmRecovery) } : {}),
    ...(responseBudget ? { responseBudget: Object.freeze(responseBudget) } : {}),
    signal: lifetime.signal,
    pollCheckpoint(stream) {
      if (phase !== 'running') throw new QueueError('stopped');
      if (!platform) throw new QueueError('invalid_input');
      return backend.pollCheckpoint(token, platform, stream);
    },
    pollMaintenance(select) {
      if (!service.isRunning()) return;
      try {
        return select();
      } catch (error) {
        if (!defer(error, 'maintenance')) throw error;
      }
    },
    wakeHistoryMaintenance() {
      historyCheckAt = 0;
      schedule();
    },
    isDrained() {
      if (phase !== 'running' || waiting || tasks.size || receivedInputs.size) return false;
      const depth = backend.depth(token);
      return depth.depthQueued === 0 && depth.depthRunning === 0;
    },
    isRunning() {
      if (phase !== 'running' || waiting) return false;
      try {
        backend.check(token);
        return true;
      } catch {
        return false;
      }
    },
    promoteGroupReply(scope, messageId) {
      if (phase !== 'running') return 'closed';
      const result = backend.promoteGroupReply(token, scope, messageId, config);
      if (result === 'queued') schedule();
      return result;
    },
    async start() {
      if (phase !== 'idle') throw new QueueError('stopped');
      token = randomUUID();
      try {
        counters.interrupted = backend.acquire(
          token,
          config.leaseMs,
          config.renewIntervalMs,
          traceSettings,
          traceMetrics.record,
          platform,
        );
      } catch (error) {
        throw safeFailure(error);
      }
      phase = 'running';
      if (options.llmRecovery) recovery = backend.llmRecovery(token, options.llmRecovery);
      if (options.autonomousReplies && limits)
        initiativeQuota = backend.autonomousQuota(token, limits, platform);
      renewAt = performance.now() + config.renewIntervalMs;
      pump();
      armTick();
      if (failure) throw failure;
    },
    registerInput(chatId, scope, current) {
      if (
        phase !== 'running' ||
        (scope && scope.chatId !== chatId) ||
        (platform !== undefined && !chatId.startsWith(platform + ':'))
      )
        return undefined;
      const input = Object.freeze({
        isCurrent() {
          if ((phase !== 'running' && phase !== 'stopping') || !current()) return false;
          try {
            backend.check(token);
            return true;
          } catch {
            return false;
          }
        },
        complete() {
          if (receivedInputs.delete(input)) completeStop();
        },
      });
      receivedInputs.set(input, { chatId, scope, current });
      return input;
    },
    async admitRouted(scope, message, decision, guard, serviceInput, received, voiceId) {
      const input = received && receivedInputs.get(received);
      if (phase !== 'running' && (phase !== 'stopping' || !input))
        return { admission: { status: 'stopped' }, decision: null };
      if (
        received &&
        (!input || input.chatId !== scope.chatId || (input.scope && input.scope !== scope))
      )
        return { admission: { status: 'paused' }, decision: null };
      if (platform !== undefined && !scope.chatId.startsWith(platform + ':'))
        throw new QueueError('invalid_input');
      try {
        const result = backend.admitRouted(
          token,
          scope,
          message,
          decision,
          config,
          input
            ? () => (input.current() ? (guard?.() ?? { journal: true }) : { journal: false })
            : guard,
          responseRate,
          options.autonomousReplies,
          serviceInput,
          voiceId,
          !!options.authorWorkControl,
        );
        if (result.admission.status === 'queue_full') counters.rejected = add(counters.rejected, 1);
        emit();
        schedule();
        return result;
      } catch (error) {
        try {
          backend.check(token);
        } catch (fatal) {
          if (!defer(fatal, 'check')) fault(fatal);
        }
        throw safeFailure(error);
      }
    },
    async admit(scope, message, decision) {
      if (phase !== 'running') return { status: 'stopped' as const };
      if (platform !== undefined && !scope.chatId.startsWith(platform + ':'))
        throw new QueueError('invalid_input');
      try {
        const expired = backend.expire(token);
        counters.expired = add(counters.expired, expired.length);
        expired.forEach(wait);
        const result = backend.admit(token, scope, message, decision, config);
        if (result.status === 'queue_full') counters.rejected = add(counters.rejected, 1);
        emit();
        schedule();
        return Object.freeze(result);
      } catch (error) {
        // Ошибка ввода/области не останавливает здоровую очередь; потеря владения обнаруживается отдельно.
        try {
          backend.check(token);
        } catch (fatal) {
          if (!defer(fatal, 'check')) fault(fatal);
        }
        throw safeFailure(error);
      }
    },
    taskChanged(scope, jobId, cancel) {
      const task = tasks.get(jobId);
      if (
        cancel &&
        task &&
        !task.publishing &&
        task.work.scope.chatId === scope.chatId &&
        task.work.scope.generation === scope.generation
      )
        finish(task, 'interrupted');
      schedule();
    },
    stop(inputSignal) {
      if (stopPromise) return stopPromise;
      if (phase === 'failed') return Promise.reject(failure);
      if (phase === 'idle' || phase === 'stopped') {
        phase = 'stopped';
        lifetime.abort();
        return Promise.resolve();
      }
      stopPromise = new Promise<void>((resolve, reject) => {
        resolveStop = resolve;
        rejectStop = reject;
      });
      phase = 'stopping';
      if (inputSignal) {
        const abandon = () => {
          receivedInputs.clear();
          completeStop();
        };
        if (inputSignal.aborted) receivedInputs.clear();
        else {
          inputSignal.addEventListener('abort', abandon, { once: true });
          clearInputListener = () => inputSignal.removeEventListener('abort', abandon);
        }
      }
      stopDeadline = performance.now() + config.stopTimeoutMs;
      stopTimer = setTimeout(() => {
        for (const task of [...tasks.values()]) finish(task, 'interrupted');
        if (!inputSignal) receivedInputs.clear();
        completeStop();
      }, config.stopTimeoutMs);
      lifetime.abort();
      for (const task of [...tasks.values()]) {
        stopTask(task);
        if (failure) break;
      }
      completeStop();
      return stopPromise;
    },
    traceStats: traceMetrics.snapshot,
    stats(): QueueStats {
      if (!waiting && (phase === 'running' || phase === 'stopping')) {
        try {
          emit();
        } catch (error) {
          if (!defer(error, 'maintenance')) throw safeFailure(error);
        }
      }
      return Object.freeze({ ...counters });
    },
  };
  return Object.freeze(service);
}
