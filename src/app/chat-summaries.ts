import { memoryObserver } from './mastra/memory';
import { privateContextStore } from '../storage/private-context-store';
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { ChatId, ConnectionScope } from '../contracts/index';
import type { LlmClient, LlmRequest, LlmResult } from '../llm/types';
import { createLlmSessionId } from '../llm/session';
import { estimateRequestInput } from '../core/context/budget';
import { createAttemptSummary } from '../core/agent-loop/summary';
import type { AgentLoopSummary } from '../core/agent-loop/types';
import type { RecapFallback } from '../core/chat-queue/agent-loop-adapter';
import type { QueueCompletion, QueueHandlerInput } from '../core/chat-queue/types';
import type { Storage } from '../storage/index';
import type { RecapWindow } from '../core/chat-summaries/context';
import { recordRecapUsage } from '../storage/recap-usage';
import { recapRequestStore } from '../storage/recap-request-store';
import { chatSummaryStore } from '../storage/chat-summary-store';
import { tokenBudgetStore } from '../storage/token-budget-store';
import { lifecycleBackend } from '../storage/lifecycle-store';
import { noticeBackend } from '../storage/notice-store';
import { summaryEngine, type SummaryRun } from '../core/chat-summaries/worker';
import { SummaryFailure, type Compression } from '../core/chat-summaries/compress';
import { localDay } from '../core/chat-summaries/calendar';
import { recap } from '../core/chat-summaries/recap';

import {
  parseRecapPeriod,
  type RecapAction,
  type RecapBounds,
} from '../core/chat-summaries/recap-period';
import type { PreparedSummaries } from '../core/context/summaries';
import { scheduleLlmCall, type LlmAdmission, type SendLlmCall } from '../core/llm-admission';
import { measureModelCall } from '../core/model-measurement';

const shortSummaryOutputTokens = 512;
const largeSummaryOutputTokens = 2048;
const shortSummaryInputTokens = 4000;

function exhausted(result: LlmResult, limit: number) {
  return result.kind === 'incomplete' || (result.kind === 'empty' && result.usage.output === limit);
}

function withSummaryOutputLimits(
  invoke: (
    request: LlmRequest,
    stepOnSend: () => number,
    current?: () => boolean,
    metadata?: Parameters<Compression['invoke']>[2],
    level?: Parameters<Compression['invoke']>[3],
    retry?: boolean,
  ) => Promise<LlmResult>,
): Compression['invoke'] {
  let nextStep = 0;
  return async (request, current, metadata, level) => {
    let step: number | undefined;
    const stepOnSend = () => (step ??= nextStep++);
    if (metadata) return invoke(request, stepOnSend, current, metadata);
    const large = estimateRequestInput(request) > shortSummaryInputTokens;
    const firstLimit = Math.min(
      request.maxOutputTokens,
      large ? largeSummaryOutputTokens : shortSummaryOutputTokens,
    );
    const send = (maxOutputTokens: number) =>
      invoke(
        { ...request, maxOutputTokens },
        stepOnSend,
        current,
        undefined,
        level,
        maxOutputTokens !== firstLimit,
      );
    const response = await send(firstLimit);
    // Провайдер может израсходовать весь выход до первого символа видимого ответа.
    if (!exhausted(response, firstLimit)) return response;
    const retryLimit = large
      ? request.maxOutputTokens
      : Math.min(request.maxOutputTokens, largeSummaryOutputTokens);
    if (retryLimit > firstLimit) {
      const retry = await send(retryLimit);
      if (!exhausted(retry, retryLimit)) return retry;
    }
    throw new SummaryFailure('output_exhausted');
  };
}

export function applicationSummaries(options: {
  storage: Storage;
  client: LlmClient;
  memoryClient?: LlmClient;
  llmAdmission?: LlmAdmission;
  model: string;
  sessionSecret: string;
  intervalMs: number;
  fragmentSize: number;
  waitMs?: number;
  thresholdTokens?: number;
  modelContext: number;
  recapWindow?: RecapWindow;
  processPart?: NonNullable<SummaryRun['processPart']>;
  inputBudget: number;
  signal: AbortSignal;
  platform: string;
  group: (id: ChatId) => boolean;
  backgroundReady: () => boolean;
}) {
  const { storage, signal } = options;
  const life = lifecycleBackend(storage),
    store = chatSummaryStore(storage, 'recap'),
    ordinary = chatSummaryStore(storage),
    budgets = tokenBudgetStore(storage);
  const engine = summaryEngine(store, options.fragmentSize);
  const ordinaryEngine = summaryEngine(ordinary, options.fragmentSize);
  const session = createLlmSessionId(
    'summary:' + options.sessionSecret,
    privateContextStore(storage).number,
  );
  const maxSummaryOutputTokens = Math.min(4096, Math.floor(options.modelContext / 2));
  function enabled(scope: ConnectionScope) {
    return life.transaction(
      scope,
      (db) =>
        db.prepare('SELECT enabled FROM chats WHERE chat_id=?').pluck().get(scope.chatId) === 1,
    );
  }
  function buildRun(
    scope: ConnectionScope,
    cutoff: number,
    work?: QueueHandlerInput,
    usage = createAttemptSummary(),
    firstDeadline?: () => number | undefined,
    previousSteps = 0,
    saveUsage?: () => void,
    recovered = false,
  ): SummaryRun {
    const abort = work?.signal ?? signal;
    const current = () => {
      try {
        return !abort.aborted && enabled(scope) && (!work || work.isCurrent());
      } catch {
        return false;
      }
    };
    const profile = options.recapWindow;
    const purpose = work ? ('direct' as const) : ('summary' as const);
    function remaining() {
      const balance = budgets.read(scope, options.group(scope.chatId), Date.now(), work?.jobId);
      const available = (work ? balance.total : (balance.summary ?? balance.total)).remaining;
      return typeof available === 'bigint' ? Number.MAX_SAFE_INTEGER : available;
    }
    return {
      ...(options.processPart && {
        processPart: options.processPart,
        observe: memoryObserver(storage),
      }),
      ...(profile && {
        adaptive: {
          ...profile,
          model: options.model,
          remaining,
          reused() {
            if (current())
              recordRecapUsage(storage, scope, {
                purpose,
                model: options.model,
                phase: 'cached',
                calls: 0,
                method: 'none',
                estimate: 0,
                started: Date.now(),
              });
          },
        },
      }),
      scope,
      cutoff,
      current,
      ...(!work
        ? {
            canStart: options.backgroundReady,
            waitMs: options.waitMs ?? 3600000,
            thresholdTokens: options.thresholdTokens ?? 10000,
          }
        : {}),
      compression: {
        sessionId: session(scope),
        signal: abort,
        outputLimit: profile?.maxOutput ?? maxSummaryOutputTokens,
        inputLimit:
          profile?.maxInput ?? Math.min(8000, options.modelContext - maxSummaryOutputTokens),
        invoke: withSummaryOutputLimits(
          async (request, stepOnSend, sourceCurrent, metadata, level, retry) => {
            const queuedAt = performance.now();
            const allowed = () =>
              current() &&
              (sourceCurrent?.() ?? true) &&
              (work !== undefined || options.backgroundReady());
            const perform = (send: SendLlmCall) => {
              const measured = profile?.measure(request) ?? {
                input: estimateRequestInput(request),
                method: 'bytes' as const,
              };
              if (
                profile &&
                (!Number.isSafeInteger(measured.input) ||
                  measured.input <= 0 ||
                  measured.input > profile.maxInput ||
                  request.maxOutputTokens > profile.maxOutput ||
                  measured.input + request.maxOutputTokens > profile.window)
              )
                throw new SummaryFailure('context_limit');
              const attempt = {
                key: 'summary:' + randomUUID(),
                detail: {
                  use: work
                    ? ('recap' as const)
                    : (metadata?.level ?? level ?? ('fragment' as const)),
                  retry: metadata?.retry ?? retry ?? false,
                },
                purpose,
                input: measured.input,
                output: request.maxOutputTokens,
              };
              const admission = work
                ? work.admitModelAttempt?.(allowed, [], attempt)
                : budgets.reserve(scope, options.group(scope.chatId), attempt, Date.now());
              if (admission === 'quota_exhausted') throw new SummaryFailure('quota');
              if (!admission || admission === 'context_stale')
                throw new SummaryFailure('cancelled');
              if (admission === 'token_budget_exhausted') throw new SummaryFailure('limit');
              if (typeof admission === 'string') throw new SummaryFailure('context_limit');
              const meter =
                typeof admission === 'object'
                  ? admission
                  : budgets.meter(scope, attempt.key, attempt.detail);
              return send(async () => {
                const step = stepOnSend();
                let dispatched = false;
                const onSend = () => {
                  const undo = metadata?.sent();
                  try {
                    usage.beginAttempt(step);
                    saveUsage?.();
                    work?.recordTrace({
                      model: { name: options.model, invoked: 'possible' },
                      summary: usage.snapshot(0),
                    });
                    dispatched = true;
                    return undo;
                  } catch (error) {
                    undo?.();
                    throw error;
                  }
                };
                const started = Date.now();
                const invokeAt = performance.now();
                const report = (result?: LlmResult) => {
                  if (!dispatched || !current()) return;
                  recordRecapUsage(storage, scope, {
                    purpose,
                    model: options.model,
                    started,
                    phase: recovered
                      ? 'recovery'
                      : (metadata?.phase ?? (work ? 'recap' : 'prepare')),
                    retry: metadata?.retry ?? false,
                    method: measured.method,
                    estimate: measured.input,
                    calls: 1,
                    waitMs: invokeAt - queuedAt,
                    elapsedMs: performance.now() - invokeAt,
                    ...(result && 'usage' in result && { usage: result.usage }),
                  });
                };
                const response = await measureModelCall(
                  meter,
                  metadata?.reflection ? (options.memoryClient ?? options.client) : options.client,
                  request,
                  { executor: 'main', step: previousSteps + step },
                  { current: allowed, onSend },
                ).catch(() => {
                  report();
                  throw new SummaryFailure(abort.aborted ? 'cancelled' : 'unavailable');
                });
                if ('usage' in response) {
                  usage.recordUsage(response.usage);
                  if (typeof admission === 'object') admission.recordUsage(response.usage);
                  else budgets.reconcile(scope, attempt.key, response.usage);
                  if (current()) saveUsage?.();
                }
                report(response);
                return response;
              }, meter.cancelBeforeSend);
            };
            const deadline = work?.deadline;
            const waitDeadline = firstDeadline?.();
            const scheduled = await scheduleLlmCall(
              options.llmAdmission,
              {
                signal: abort,
                current: allowed,
                ...(deadline === undefined ? {} : { deadline }),
                ...(waitDeadline === undefined ? {} : { waitDeadline }),
                ...(work ? { jobSignal: work.signal } : {}),
              },
              perform,
              work ? 'direct' : 'background',
            );
            if (scheduled.kind === 'ready') return scheduled.value;
            throw new SummaryFailure(
              scheduled.kind === 'background_busy' ? 'busy' : scheduled.kind,
            );
          },
        ),
      },
    };
  }
  async function tick() {
    for (const id of life.activeChatIds(options.platform)) {
      if (signal.aborted || !options.backgroundReady()) return;
      try {
        const scope = life.current(id, true);
        if (!enabled(scope)) continue;
        const settings = await storage.contextState.settings(scope);
        const bounds = store.bounds(scope);
        if (settings && bounds.first !== null && bounds.cutoff !== null) {
          try {
            const run = buildRun(scope, bounds.cutoff);
            await engine.maintain(run, bounds.first, Date.now(), settings.timezone);
            if (run.observe && run.adaptive && run.current() && options.backgroundReady()) {
              const { reflectMemory } = await import('./mastra/observations');
              await reflectMemory(storage, scope, bounds.cutoff + 1, run.compression);
            }
            life.transaction(scope, (db) =>
              db
                .prepare('INSERT OR REPLACE INTO summary_wait VALUES(?,?,?,?)')
                .run(scope.chatId, scope.generation, 'batch', Date.now()),
            );
          } catch (error) {
            if (error instanceof SummaryFailure && error.reason !== 'cancelled') {
              const reasons: Partial<Record<SummaryFailure['reason'], string>> = {
                output_exhausted: 'output',
                limit: 'quota',
                quota: 'quota',
                llm_wait_timeout: 'time',
                busy: 'busy',
                deferred: 'busy',
                rate_limit: 'busy',
                unavailable: 'access',
              };
              life.transaction(scope, (db) =>
                db
                  .prepare('INSERT OR REPLACE INTO summary_wait VALUES(?,?,?,?)')
                  .run(
                    scope.chatId,
                    scope.generation,
                    reasons[error.reason] ?? 'unknown',
                    Date.now(),
                  ),
              );
            }
            throw error;
          }
        }
      } catch (error) {
        if (signal.aborted) return;
        if (
          !(error instanceof SummaryFailure) &&
          !['stale_scope', 'uncertain_connection'].includes((error as { code: string }).code)
        )
          throw error;
      }
    }
  }
  async function finishRecap(
    work: QueueHandlerInput,
    reply: NonNullable<QueueCompletion['recapReply']>,
    binding: NonNullable<QueueCompletion['recapSources']>,
    action: RecapAction & { readonly known?: RecapBounds },
    decision?: { summary: AgentLoopSummary; model: string },
  ): Promise<QueueCompletion> {
    const progress = recapRequestStore(storage, work.scope, work.jobId);
    let durable = !!progress.read();
    const previous = decision?.summary ?? (durable ? progress.attempts() : undefined);
    if (decision && work.isCurrent() && binding.current()) {
      const { input, output } = decision.summary.usage;
      recordRecapUsage(storage, work.scope, {
        purpose: 'direct',
        model: decision.model,
        phase: 'period',
        method: 'none',
        started: Date.now(),
        elapsedMs: decision.summary.durationMs,
        calls: decision.summary.attempts,
        estimate: 0,
        usage: { input: input.knownTokens, output: output.knownTokens },
      });
    }
    const usage = createAttemptSummary(previous),
      started = Date.now();
    let firstDeadline: number | undefined;
    const run = buildRun(
      work.scope,
      reply.root - 1,
      work,
      usage,
      () => {
        const deadline = firstDeadline;
        firstDeadline = undefined;
        return deadline;
      },
      previous?.steps,
      () => {
        if (durable) progress.saveAttempts(usage.snapshot(Date.now() - started));
      },
      durable,
    );
    const current = () => run.current() && binding.current();
    let text = '',
      entries: readonly number[] = [],
      sources: readonly number[] = [];
    let failure:
      | 'quota_exhausted'
      | 'context_limit'
      | 'token_budget_exhausted'
      | 'unavailable'
      | 'rate_limit'
      | 'llm_wait_timeout'
      | 'llm_provider_paused'
      | undefined;
    if (action.kind === 'clarify') text = action.question;
    else
      try {
        let admission: Promise<void> | undefined;
        let calls = 0;
        let firstPart: number | undefined;
        function begin() {
          if (durable || action.kind !== 'period') return;
          progress.begin(reply.root, action.period);
          durable = true;
        }
        const result = await recap(
          engine,
          store,
          {
            ...run,
            current,
            beforeCompute: begin,
            ...(run.processPart && {
              processPart: async (...args: Parameters<NonNullable<SummaryRun['processPart']>>) => {
                const note = await run.processPart!(...args);
                if (!current()) throw new SummaryFailure('cancelled');
                progress.remember(note.entry.id, 'confirmed', '', current);
                return note;
              },
            }),
            jobId: work.jobId,
            async checkpoint(summary, request, claimCurrent, send) {
              begin();
              const key = createHash('sha256')
                .update(
                  JSON.stringify([
                    options.model,
                    request.system,
                    request.messages,
                    request.maxOutputTokens,
                  ]),
                )
                .digest('hex');
              const existing = run.adaptive ? undefined : progress.note(summary, key);
              if (existing !== undefined)
                return { kind: 'complete', text: existing, usage: { input: 0, output: 0 } };
              if (
                (run.adaptive && firstPart !== undefined && firstPart !== summary) ||
                calls >= 8 ||
                (calls > 0 &&
                  work.deadline !== undefined &&
                  work.deadline - performance.now() < 5_000)
              )
                throw new SummaryFailure('resume');
              firstPart ??= summary;
              calls++;
              const response = await send();
              if (!claimCurrent()) throw new SummaryFailure('cancelled');
              if (!run.adaptive && response.kind === 'complete')
                progress.remember(summary, key, response.text, claimCurrent);
              return response;
            },
            beforeRaw: () =>
              (admission ??= (async () => {
                begin();
                if (options.llmAdmission) {
                  firstDeadline = options.llmAdmission.waitUntil(work.deadline);
                  const ready = await options.llmAdmission.direct(
                    {
                      signal: work.signal,
                      jobSignal: work.signal,
                      waitDeadline: firstDeadline,
                      ...(work.deadline === undefined ? {} : { deadline: work.deadline }),
                      current,
                    },
                    () => true,
                  );
                  if (ready.kind !== 'ready')
                    throw new SummaryFailure(
                      ready.kind === 'background_busy' ? 'busy' : ready.kind,
                    );
                }
                const quota = work.checkRequestQuota?.();
                if (quota === 'quota_exhausted') throw new SummaryFailure('quota');
                if (quota === false) throw new SummaryFailure('cancelled');
              })()),
          },
          action.period,
        );
        text = result.text;
        entries = result.entries;
        sources = result.ids;
      } catch (error) {
        if (!(error instanceof SummaryFailure)) throw error;
        if (error.reason === 'resume') return { outcome: 'completed', resumeRecap: true };
        if (error.reason === 'cancelled') {
          if (durable && work.isCurrent() && binding.current() && !work.signal.aborted)
            return { outcome: 'completed', resumeRecap: true };
          return { outcome: 'interrupted' };
        }
        if (durable) progress.clear();
        failure =
          error.reason === 'limit'
            ? 'token_budget_exhausted'
            : error.reason === 'quota'
              ? 'quota_exhausted'
              : error.reason === 'context_limit' ||
                  error.reason === 'rate_limit' ||
                  error.reason === 'llm_wait_timeout' ||
                  error.reason === 'llm_provider_paused'
                ? error.reason
                : 'unavailable';
      }
    if (!failure && !usage.snapshot(0).attempts) {
      const admission = work.admitModelAttempt?.(current, [work.messageId]);
      if (admission === 'quota_exhausted') failure = admission;
      else if (!admission || admission === 'context_stale') return { outcome: 'interrupted' };
    }
    if (durable && failure) progress.clear();
    if (!failure && action.kind === 'period') {
      if (!durable) progress.begin(reply.root, action.period);
      durable = true;
      progress.saveAttempts(usage.snapshot(Date.now() - started));
      progress.publishing();
    }
    const summary = usage.snapshot(Date.now() - started);
    const result =
      failure === 'unavailable'
        ? {
            kind: 'error' as const,
            code: 'client_failure' as const,
            message: 'Сводка временно недоступна.',
            summary,
          }
        : failure
          ? { kind: failure, summary }
          : { kind: 'complete' as const, text, summary };
    work.recordTrace({
      summary,
      model: {
        name:
          decision && summary.attempts === decision.summary.attempts
            ? decision.model
            : summary.attempts
              ? options.model
              : null,
        invoked: summary.attempts ? 'yes' : 'no',
      },
      resultKind: result.kind,
    });
    return {
      result,
      ...(durable && !failure && { durableRecap: true }),
      outcome: failure === 'rate_limit' ? 'rate_limit' : failure ? 'failed' : 'completed',
      ...(!failure &&
        (reply.previous !== undefined || action.kind === 'clarify') && {
          recapReply: {
            ...reply,
            ...(action.kind === 'clarify' && { known: action.known ?? {} }),
          },
        }),
      recapSources: {
        current: () => binding.current() && store.current(work.scope, entries),
        sourceIds: [...new Set([...binding.sourceIds, ...sources])],
      },
    };
  }
  return {
    async run() {
      while (!signal.aborted) {
        await tick();
        await delay(options.intervalMs, undefined, { signal }).catch((error) => {
          if (!signal.aborted) throw error;
        });
      }
    },
    context(
      scope: ConnectionScope,
      cutoff: number,
      timezone: string,
      now: number,
    ): PreparedSummaries | undefined {
      if (!ordinary.hasComposites(scope)) return;
      const today = localDay(now, timezone);
      const periods = [1, 2, 3].map((n) => ({
        level: 'day' as const,
        period: localDay(now, timezone, -n),
      }));
      const choices = [
        ...periods,
        {
          level: 'rolling' as const,
          period: { ...today, from: localDay(now, timezone, -7).from, to: today.from },
        },
      ];
      const entries = choices.flatMap(({ period, level }) => {
        const ids = ordinary.ids(scope, period, cutoff);
        const entry = ordinaryEngine.ready(scope, period, level, cutoff, ids)?.entry;
        return entry?.text ? [{ ...entry, timezone, ids }] : [];
      });
      return entries.length
        ? {
            entries,
            inputBudget: options.inputBudget,
            current: (ids) => ordinary.current(scope, ids),
          }
        : undefined;
    },
    async answer(work: QueueHandlerInput): Promise<QueueCompletion | RecapFallback | null> {
      if (!work.route || work.route.kind === 'initiative') return null;
      const source = await storage.contextMessages.get(work.scope, work.messageId);
      if (!source) return null;
      const pending = source.replyToMessageId
        ? store.recapInput(work.scope, work.messageId)
        : undefined;
      if (pending === 'closed') return { outcome: 'interrupted' };
      // Самостоятельного выбора пересказа по тексту нет. Связь с вопросом проверена БД.
      const explicit = !!pending;
      const settings = await storage.contextState.settings(work.scope);
      if (!settings?.enabled) return null;
      const timezone = pending?.timezone ?? settings.timezone;
      const reply = {
        timezone,
        root: pending?.root ?? work.messageId,
        actor: source.userId,
        ...(pending && { previous: pending.prompt }),
      };
      const binding = {
        current() {
          if (!noticeBackend(storage).sourceVisible(work.scope, work.messageId)) return false;
          if (!pending) return true;
          const fresh = store.recapInput(work.scope, work.messageId);
          return fresh !== 'closed' && fresh?.prompt === pending.prompt;
        },
        sourceIds: pending ? [pending.root, pending.prompt] : [],
      };
      const saved = recapRequestStore(storage, work.scope, work.jobId).read();
      if (saved) {
        if (reply.root !== saved.root || !binding.current()) return { outcome: 'interrupted' };
        return finishRecap(work, reply, binding, {
          kind: 'period',
          period: { from: saved.from, to: saved.to, timezone: saved.timezone },
        });
      }
      const original = pending
        ? await storage.contextMessages.get(work.scope, pending.root)
        : source;
      if (!original) return { outcome: 'interrupted' };
      const parsed = parseRecapPeriod(
        source.text,
        source.timestamp,
        timezone,
        pending?.known,
        original.timestamp,
      );
      if (explicit && parsed.kind === 'period') return finishRecap(work, reply, binding, parsed);
      const known = parsed.kind === 'clarify' ? parsed.known : {};
      return {
        choice: {
          timestamp: original.timestamp,
          timezone,
          known,
          ...(parsed.kind === 'period' && { requestedPeriod: parsed.period }),
          explicit,
          firstAvailable: () => store.bounds(work.scope, reply.root - 1).first,
        },
        sources: binding,
        ...(pending && { previous: reply }),
        finish(action, summary, model, current) {
          return finishRecap(
            { ...work, isCurrent: () => work.isCurrent() && current() },
            reply,
            binding,
            { ...action, known },
            { summary, model },
          );
        },
      };
    },
  };
}
