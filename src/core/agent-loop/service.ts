import { requestMeter } from '../../contracts/request-meter';
import type { LlmClient, LlmRequest, LlmMessage, LlmToolCall, RequestMeter } from '../../llm/types';
import { responseRecovery } from './response-recovery';
import { agentError } from './errors';
import { createAttemptSummary } from './summary';
import { loopOptions, parseAttempt, prepareLoopInput } from './validation';
import type { ParsedAttempt } from './validation';
import type { LlmAdmission, SendLlmCall } from '../llm-admission';
import { measureModelCall } from '../model-measurement';
import type {
  AgentLoop,
  LoopTools,
  AgentLoopInput,
  AgentLoopOptions,
  AgentLoopOutcome,
  AgentLoopExecution,
  AttemptAdmission,
} from './types';

type Stop = { readonly kind: 'cancelled' | 'deadline_exceeded' };
/** Только внедрённый клиент. Фабрика не создаёт инфраструктурные ресурсы. */
export function createAgentLoop(
  client: LlmClient,
  options: AgentLoopOptions = {},
  onAttempt?: (summary: import('./types').AgentLoopSummary) => void,
  allowAttempt?: (
    request: Readonly<LlmRequest>,
    ordinal: number,
    restored?: boolean,
  ) => AttemptAdmission,
  tools?: LoopTools,
  decorateRequest?: (request: LlmRequest) => LlmRequest,
  scheduling?: {
    readonly admission: LlmAdmission;
    readonly deadline?: number;
    readonly jobSignal?: AbortSignal;
    readonly current: () => boolean;
  },
  verifyInput?: (signal: AbortSignal) => Promise<boolean>,
  meter?: RequestMeter,
): AgentLoop {
  const config = loopOptions(options);
  let invoke: LlmClient['complete'];
  try {
    const complete = client.complete;
    if (typeof complete !== 'function') throw Error();
    invoke = complete.bind(client);
  } catch {
    throw new TypeError('Некорректный клиент агентного цикла.');
  }
  return Object.freeze({
    async run(input: AgentLoopInput): Promise<AgentLoopExecution> {
      const started = performance.now();
      const summary = createAttemptSummary(tools?.fileCreation?.previous);
      let contextRecovery = false;
      const recovery = responseRecovery(tools?.recovery);
      const finish = (
        outcome:
          AgentLoopOutcome | Omit<Extract<AgentLoopExecution, { kind: 'recap_action' }>, 'summary'>,
      ): AgentLoopExecution =>
        Object.freeze({
          ...outcome,
          ...(contextRecovery &&
            outcome.kind !== 'recap_action' && { contextRecovery: true as const }),
          summary: {
            ...summary.snapshot(Math.max(0, performance.now() - started), tools?.helperSummary?.()),
            ...recovery.report(outcome.kind === 'complete'),
          },
        });
      let prepared: AgentLoopInput & Pick<LlmRequest, typeof requestMeter>;
      try {
        prepared = { ...prepareLoopInput(input), ...(meter && { [requestMeter]: meter }) };
      } catch {
        return finish(agentError('invalid_input'));
      }
      if (prepared.signal?.aborted) return finish({ kind: 'cancelled' });
      const controller = new AbortController();
      const deadline = started + config.timeoutMs;
      let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
      let pauseTimer: ReturnType<typeof setTimeout> | undefined;
      let stopped: Stop | undefined;
      let resolveStop: (value: ParsedAttempt) => void = () => {};
      const halted = new Promise<ParsedAttempt>((resolve) => {
        resolveStop = resolve;
      });
      const stop = (kind: Stop['kind']) => {
        if (stopped) return;
        stopped = { kind };
        resolveStop({ outcome: stopped, usage: { input: null, output: null } });
        controller.abort();
      };
      const checkStopped = () => {
        if (!stopped && performance.now() >= deadline) stop('deadline_exceeded');
        return stopped;
      };
      const onAbort = () => stop('cancelled');
      const armDeadline = () => {
        if (checkStopped()) return;
        deadlineTimer = setTimeout(armDeadline, Math.ceil(deadline - performance.now()));
      };
      try {
        prepared.signal?.addEventListener('abort', onAbort, { once: true });
        if (prepared.signal?.aborted) onAbort();
        armDeadline();
        let attempts = 0,
          parentStep = 0,
          stepAttempts = 0;
        const transcript: LlmMessage[] = prepared.messages.map((m) => ({ ...m }));
        const executions = new Map<
          string,
          { call: LlmToolCall; text: ReturnType<LoopTools['execute']> }
        >();
        const safeCurrent = () => !tools || tools.current();
        let compact: LlmRequest | undefined;
        let recoveryTried = false;
        let compactContinues = false;
        let retryFileAlone = false;
        // До отправки провайдеру шаг ещё не потрачен, после попытки — потрачен.
        const lastRequest = (afterAttempt: boolean) =>
          parentStep + Number(afterAttempt) + (tools?.helperSteps() ?? 0) + 1 >= config.maxSteps;
        async function prepareFinal(
          afterAttempt: boolean,
          recovery = true,
          providerRefused = false,
        ) {
          if (
            compact ||
            (recovery && recoveryTried) ||
            !safeCurrent() ||
            parentStep + Number(afterAttempt) >= config.maxSteps
          )
            return false;
          const final = await Promise.race([
            tools?.compact?.(
              { ...prepared, signal: controller.signal },
              recovery,
              lastRequest(afterAttempt),
              {
                step: parentStep + Number(afterAttempt) + tools.helperSteps(),
                deadline,
                cause: providerRefused ? 'provider' : afterAttempt ? 'tool' : 'admission',
              },
            ),
            halted.then(() => undefined),
          ]);
          if (checkStopped() || !safeCurrent()) return false;
          if (!final || final === 'context_limit') return final;
          compact = final;
          compactContinues = recovery;
          if (recovery) recoveryTried = true;
          contextRecovery ||= recovery;
          if (afterAttempt) parentStep++;
          stepAttempts = 0;
          return true;
        }
        continuation: for (;;) {
          const available = compact
            ? compact.tools
            : tools
              ? await Promise.race([
                  tools.schemas({ ...prepared, messages: transcript }),
                  halted.then(() => undefined),
                ])
              : undefined;
          const offered = retryFileAlone
            ? available?.filter((tool) => tool.name === 'create_file')
            : !compact && tools?.readyForAnswer && parentStep + 1 >= config.maxSteps
              ? available?.filter(
                  (tool) =>
                    tool.name === 'respond_to' ||
                    tool.name === 'respond_topic' ||
                    tool.name === 'create_file' ||
                    tools.reminderToolNames?.includes(tool.name) ||
                    tools.recapToolNames?.includes(tool.name),
                )
              : available;
          if (!safeCurrent()) return finish({ kind: 'cancelled' });
          const base: LlmRequest = {
            ...(meter && { [requestMeter]: meter }),
            system: retryFileAlone
              ? prepared.system +
                '\nВ предыдущем ходе действия не выполнялись. Для отправки файла вызови только create_file. Для уточнения или отказа ответь текстом.'
              : prepared.system,
            messages: structuredClone(transcript),
            ...(offered?.length ? { tools: structuredClone(offered) } : {}),
            maxOutputTokens: prepared.maxOutputTokens,
            sessionId: prepared.sessionId,
            signal: controller.signal,
          };
          const request = recovery.reserve(
            compact ? { ...compact, signal: controller.signal } : (decorateRequest?.(base) ?? base),
          );
          let calls: readonly LlmToolCall[] | undefined;
          let recoveryCalls: readonly LlmToolCall[] | undefined;
          const perform = (
            send: SendLlmCall,
          ):
            | AgentLoopOutcome
            | { readonly kind: 'started'; readonly pending: Promise<ParsedAttempt> } => {
            const before = checkStopped();
            if (before) return before;
            const admission = allowAttempt ? allowAttempt(request, attempts + 1) : true;
            if (
              admission === 'quota_exhausted' ||
              admission === 'token_budget_exhausted' ||
              admission === 'context_limit' ||
              admission === 'initiative_budget_exhausted'
            )
              return { kind: admission };
            if (admission === false || admission === 'context_stale') return { kind: 'cancelled' };
            const reservation = admission === true ? undefined : admission;
            let counted = false;
            let pending: Promise<ParsedAttempt> | undefined;
            const beginAttempt = () => {
              summary.beginAttempt(parentStep);
              counted = true;
              onAttempt?.(
                summary.snapshot(
                  Math.max(0, performance.now() - started),
                  tools?.helperSummary?.(),
                ),
              );
              return !checkStopped();
            };
            try {
              if (!checkStopped() && (verifyInput || beginAttempt())) {
                let parsed: ParsedAttempt | undefined;
                pending = send(async () => {
                  if (
                    verifyInput &&
                    (!(await verifyInput(controller.signal).catch(() => false)) ||
                      checkStopped() ||
                      !beginAttempt())
                  ) {
                    if (counted) summary.cancelAttempt(parentStep);
                    reservation?.cancelBeforeSend();
                    parsed = parseAttempt({ kind: 'error', code: 'cancelled' });
                    return { kind: 'error', code: 'cancelled', message: 'Источник недоступен.' };
                  }
                  const value = await measureModelCall(
                    reservation,
                    () => {
                      attempts++;
                      stepAttempts++;
                      return invoke(request);
                    },
                    { executor: 'main', step: parentStep },
                  );
                  if (
                    tools &&
                    value?.kind === 'tool_calls' &&
                    (!compact ||
                      (compactContinues && offered?.length) ||
                      (value.calls.length === 1 &&
                        value.calls[0]?.name === 'respond_to' &&
                        offered?.some((t) => t.name === 'respond_to')))
                  )
                    calls = value.calls;
                  if (!calls && recovery.choosing() && value?.kind === 'tool_calls')
                    recoveryCalls = value.calls;
                  parsed = parseAttempt(value);
                  if (parsed.outcome.kind === 'error' && parsed.outcome.code === 'client_failure')
                    reservation?.failed?.();
                  if (parsed.usage.input !== null || parsed.usage.output !== null)
                    reservation?.recordUsage(parsed.usage);
                  return value;
                }).then(
                  () => parsed ?? parseAttempt(undefined),
                  () => parseAttempt(undefined),
                );
              }
            } finally {
              if (!pending) {
                if (counted) summary.cancelAttempt(parentStep);
                reservation?.cancelBeforeSend();
              }
            }
            if (!pending) return checkStopped() ?? agentError('client_failure');
            return { kind: 'started', pending };
          };
          const restored = tools?.fileCreation?.restore?.(request);
          if (restored === 'stale') return finish({ kind: 'cancelled' });
          if (restored) {
            if (
              (allowAttempt && allowAttempt(request, attempts + 1, true) !== true) ||
              (verifyInput && !(await verifyInput(controller.signal)))
            )
              return finish({ kind: 'cancelled' });
            calls = restored;
          }
          const scheduled = restored
            ? {
                kind: 'ready' as const,
                value: {
                  kind: 'started' as const,
                  pending: Promise.resolve(
                    parseAttempt({
                      kind: 'tool_calls',
                      calls: restored,
                      text: null,
                      usage: { input: null, output: null },
                    }),
                  ),
                },
              }
            : scheduling
              ? await scheduling.admission.direct(
                  {
                    signal: controller.signal,
                    ...(scheduling.jobSignal ? { jobSignal: scheduling.jobSignal } : {}),
                    deadline: Math.min(deadline, scheduling.deadline ?? Infinity),
                    current: () => scheduling.current() && safeCurrent(),
                  },
                  perform,
                )
              : { kind: 'ready' as const, value: perform((send) => send()) };
          if (scheduled.kind !== 'ready') {
            if (scheduled.kind === 'llm_wait_timeout' || scheduled.kind === 'llm_provider_paused')
              return finish(checkStopped() ?? { kind: scheduled.kind });
            return finish(
              checkStopped() ?? { kind: contextRecovery ? 'context_limit' : 'cancelled' },
            );
          }
          if (scheduled.value.kind !== 'started') {
            if (scheduled.value.kind === 'context_limit' && (await prepareFinal(false)) === true)
              continue;
            if (contextRecovery && scheduled.value.kind === 'cancelled' && !checkStopped())
              return finish({ kind: 'context_limit' });
            return finish(scheduled.value);
          }
          const result = await Promise.race([scheduled.value.pending, halted]);
          const after = checkStopped();
          if (after) return finish(after);
          if (!restored) summary.recordUsage(result.usage);
          const outcome = result.outcome;
          if (!calls && tools?.recovery && safeCurrent()) {
            const next = await Promise.race([
              recovery.next(
                result,
                request,
                controller.signal,
                parentStep + 1 + tools.helperSteps() < config.maxSteps &&
                  deadline - performance.now() > 500,
                recoveryCalls,
              ),
              halted.then(() => undefined),
            ]);
            if (checkStopped() || !safeCurrent()) return finish(stopped ?? { kind: 'cancelled' });
            if (next) {
              if ('finish' in next) return finish(next.finish);
              compact = next.request;
              compactContinues = false;
              parentStep++;
              stepAttempts = 0;
              continue;
            }
          }
          if (outcome.kind === 'error' && outcome.code === 'context_length') {
            if ((await prepareFinal(true, true, true)) === true) continue;
            return finish({ kind: 'context_limit' });
          }
          if (tools && !safeCurrent())
            return finish({ kind: contextRecovery ? 'context_limit' : 'cancelled' });
          if (tools && calls) {
            if (
              !calls.length ||
              calls.length > 64 ||
              new Set(calls.map((c) => c.id)).size !== calls.length ||
              calls.some(
                (c) => !c.id || typeof c.name !== 'string' || typeof c.arguments !== 'string',
              )
            )
              return finish(agentError('invalid_response'));
            tools.fileCreation?.observe(request, calls);
            const terminalCall = calls.find(
              (call) =>
                (tools.recapToolNames?.includes(call.name) ||
                  tools.reminderToolNames?.includes(call.name) ||
                  tools.actionToolNames?.includes(call.name) ||
                  (tools.fileCreation && call.name === 'create_file') ||
                  call.name === 'respond_topic' ||
                  call.name === 'respond_to') &&
                offered?.some((tool) => tool.name === call.name),
            );
            const lastStep = parentStep + 1 + tools.helperSteps() >= config.maxSteps;
            if (terminalCall && calls.length !== 1) {
              // Файл и отдельная подпись конфликтуют. Повторяем выбор до выполнения обоих действий.
              if (
                !retryFileAlone &&
                !compact &&
                !lastStep &&
                tools.fileCreation &&
                calls.length === 2 &&
                calls.some((c) => c.name === 'create_file') &&
                calls.some((c) => c.name === 'respond_topic' || c.name === 'respond_to') &&
                calls.every((c) => offered?.some((schema) => schema.name === c.name))
              ) {
                retryFileAlone = true;
                parentStep++;
                stepAttempts = 0;
                continue;
              }
              return finish(agentError('invalid_response'));
            }
            if (lastStep && !terminalCall) return finish({ kind: 'step_limit' });
            if (compact && compactContinues) {
              transcript.splice(0, transcript.length, ...compact.messages);
              compact = undefined;
            }
            transcript.push({ role: 'assistant', toolCalls: calls });
            const pendingIds = calls.map((c) => c.id);
            const batchRequest = () => ({
              ...request,
              messages: [...request.messages, ...transcript.slice(request.messages.length)],
            });
            const isLoopCurrent = () => !checkStopped();
            tools.beginBatch(batchRequest(), pendingIds, parentStep + 1, isLoopCurrent);
            const execute = (call: LlmToolCall) => {
              const cached = executions.get(call.id);
              if (cached) {
                if (
                  cached.call.name !== call.name ||
                  cached.call.arguments !== call.arguments ||
                  !offered?.some((t) => t.name === call.name)
                )
                  return Promise.resolve('{"error":"tool_denied"}');
                return cached.text;
              }
              const text = tools.execute(call, offered ?? []);
              executions.set(call.id, { call, text });
              return text;
            };
            for (let i = 0; i < calls.length;) {
              if (checkStopped() || !safeCurrent()) return finish(stopped ?? { kind: 'cancelled' });
              const batch = [calls[i++]!];
              while (batch[0]!.name === 'delegate' && calls[i]?.name === 'delegate')
                batch.push(calls[i++]!);
              const results = await Promise.race([
                Promise.all(batch.map(execute)),
                halted.then(() => undefined),
              ]);
              const helperFailure = tools.modelFailure?.();
              if (helperFailure) return finish({ kind: helperFailure });
              if (!results || !safeCurrent()) return finish(stopped ?? { kind: 'cancelled' });
              if (
                results.some(
                  (output) => typeof output !== 'string' && output.kind === 'tool_overflow',
                )
              ) {
                if ((await prepareFinal(true)) === true) continue continuation;
                return finish({ kind: 'context_limit' });
              }
              for (const [index, call] of batch.entries()) {
                const output = results[index]!;
                if (typeof output !== 'string') {
                  if (call !== terminalCall || output.kind === 'tool_overflow')
                    return finish(agentError('invalid_response'));
                  if (output.kind === 'action_answer')
                    return tools.actionToolNames?.includes(call.name) &&
                      tools.actionAnswer?.()?.text === output.text
                      ? finish({ kind: 'complete', text: output.text })
                      : finish(agentError('invalid_response'));
                  if (output.kind === 'file_answer')
                    return call.name === 'create_file' && tools.fileCreation
                      ? finish({ kind: 'complete', text: output.text })
                      : finish(agentError('invalid_response'));
                  if (output.kind === 'reminder_handled')
                    return tools.reminderToolNames?.includes(call.name)
                      ? finish({ kind: 'complete', text: '' })
                      : finish(agentError('invalid_response'));
                  if (output.kind === 'addressed_answer')
                    return call.name === 'respond_to'
                      ? finish({ kind: 'complete', text: output.text, recipient: output.target })
                      : finish(agentError('invalid_response'));
                  if (output.kind === 'topic_answer')
                    return call.name === 'respond_topic'
                      ? finish({ kind: 'complete', text: output.text })
                      : finish(agentError('invalid_response'));
                  return finish({ kind: 'recap_action', action: output });
                }
                if (compact)
                  return finish({ kind: contextRecovery ? 'context_limit' : 'step_limit' });
                transcript.push({ role: 'tool', callId: call.id, text: output });
              }
              tools.beginBatch(batchRequest(), pendingIds.slice(i), parentStep + 1, isLoopCurrent);
            }
            if (tools.readyForAnswer?.(lastRequest(true))) {
              const final = await prepareFinal(true, false);
              if (final === true) continue;
              if (final === 'context_limit') return finish({ kind: 'context_limit' });
            }
            if (lastStep) return finish({ kind: 'step_limit' });
            parentStep++;
            stepAttempts = 0;
            continue;
          }
          if (outcome.kind === 'error' && outcome.code === 'server' && config.retryServerErrors) {
            if (stepAttempts >= config.maxAttemptsPerStep)
              return finish({ kind: 'attempt_limit', lastErrorCode: 'server' });
            const pause = new Promise<void>((resolve) => {
              pauseTimer = setTimeout(resolve, config.retryDelayMs);
            });
            try {
              await Promise.race([pause, halted]);
            } finally {
              clearTimeout(pauseTimer);
              pauseTimer = undefined;
            }
            continue;
          }
          return finish(
            contextRecovery && outcome.kind !== 'complete' ? { kind: 'context_limit' } : outcome,
          );
        }
      } catch {
        return finish(stopped ?? agentError('client_failure'));
      } finally {
        clearTimeout(deadlineTimer);
        clearTimeout(pauseTimer);
        try {
          prepared.signal?.removeEventListener('abort', onAbort);
        } catch {
          /* Без исходной диагностики. */
        }
      }
    },
  });
}
