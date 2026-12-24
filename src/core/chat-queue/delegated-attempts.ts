import { sentAttempt, offeredCalls } from './attempt-topics';
import { randomUUID } from 'node:crypto';
import type { LlmClient, LlmRequest, LlmUsage } from '../../llm/types';
import { createDelegation, type DelegationHost } from '../agent-loop/delegation';
import { delegationBudget } from '../agent-loop/delegation-budget';
import { helperMeasurement, type HelperWindow } from '../agent-loop/delegation-context';
import { delegateEnvelopeBytes, detailSchema } from '../agent-loop/delegation-result';
import type { DelegationDetails } from '../../contracts/reply-diagnostics';
import { toolAuthorization } from '../../tools/authorization';
import type { ToolContext } from '../../contracts/tool';
import type { QueueHandlerInput } from './types';
import type { AgentLoopOptions } from '../agent-loop/types';
import { estimateRequestInput, byteRequestInput, messageInputCost } from '../context/budget';
import { scheduleLlmCall, type LlmAdmission, type SendLlmCall } from '../llm-admission';
import { requestMeter } from '../../contracts/request-meter';
import { measureModelCall } from '../model-measurement';
import type { ModelStep } from '../../contracts/chat-metrics';

export { delegateFeedback, fitsToolEnvelope } from '../agent-loop/delegation-result';

/** Верхняя граница бюджета выдачи с учётом обрамления и пока не полученных ответов. */
export function feedbackLimit(request: LlmRequest, pending: readonly string[], limit = Infinity) {
  const room =
    limit - estimateRequestInput(request) - Buffer.byteLength(JSON.stringify(detailSchema)) - 128;
  const overhead = pending.reduce(
    (n, id) => n + messageInputCost(Buffer.byteLength(JSON.stringify(id))),
    0,
  );
  return Math.max(
    512,
    Math.min(delegateEnvelopeBytes, Math.floor((room - overhead) / Math.max(1, pending.length))),
  );
}

/** Прогноз включает основное сообщение assistant с вызовами и уже полученные ответы инструментов. */
export function finalRequestReserve(
  request: LlmRequest,
  pending: readonly string[],
  resultEnvelopeBytes = delegateEnvelopeBytes,
  details = false,
) {
  return (
    estimateRequestInput(request) +
    request.maxOutputTokens +
    (details ? Buffer.byteLength(JSON.stringify(detailSchema)) + 128 : 0) +
    pending.reduce(
      (sum, id) =>
        sum + messageInputCost(resultEnvelopeBytes + Buffer.byteLength(JSON.stringify(id))),
      0,
    )
  );
}

/** Создаётся один раз для задания. Родитель и помощники делят ordinal, допуск и срок. */
export function createJobModelAttempts(
  work: QueueHandlerInput,
  allow: () => boolean,
  admission?: LlmAdmission,
  photoSourceId?: number,
  continued = false,
  inputPhoto?: import('../../contracts/message-image').MessageImage,
) {
  // Разбор обращения и отложенное выполнение учитываются отдельно, как и возобновление.
  const attemptPrefix =
    'job:' +
    work.jobId +
    (work.voiceAnswer || continued || work.authorCheck || work.resumedRequest
      ? ':' + randomUUID()
      : '');
  let ordinal = 0;
  let helperFailure: 'rate_limit' | 'llm_wait_timeout' | 'llm_provider_paused' | undefined;
  // Повтор сохраняет объект запроса. Продолжение после чтения получает новый.
  const helperUsage = new WeakMap<LlmRequest, LlmUsage[]>();
  const steps: LlmUsage[][] = [];
  function reserve(
    request: LlmRequest,
    ids: readonly number[],
    final?: import('../../storage/token-budget-store').FinalBudget,
    use?: import('../../contracts/token-breakdown').PurposeHint,
  ) {
    if (
      !work.route ||
      !work.admitModelAttempt ||
      work.signal.aborted ||
      !work.isCurrent() ||
      !allow()
    )
      return false;
    const key = attemptPrefix + ':' + ++ordinal;
    const schema = request.tools ? Buffer.byteLength(JSON.stringify(request.tools)) : 0;
    const tool = request.messages.reduce(
      (n, m) =>
        n + (m.role === 'tool' ? messageInputCost(Buffer.byteLength(JSON.stringify(m))) : 0),
      0,
    );
    const history = Math.max(0, byteRequestInput(request) - schema - tool);
    const admitted = work.admitModelAttempt(
      allow,
      photoSourceId === undefined ? ids : ids.filter((id) => id !== photoSourceId),
      {
        key,
        detail: { ...(use && { use }), estimate: { history, schema, tool } },
        purpose: work.route.kind === 'initiative' ? 'initiative' : 'direct',
        input: estimateRequestInput(request),
        output: request.maxOutputTokens,
      },
      final,
    );
    if (typeof admitted !== 'object') return admitted;
    return {
      ...admitted,
      offeredCalls: (calls: readonly import('../../llm/types').LlmToolCall[]) =>
        offeredCalls(work, key, request, calls),
      sent(step?: ModelStep) {
        admitted.sent?.(step);
        sentAttempt(work, key, request, step);
        if (!request.messages.some((m) => m.role === 'user' && (m.image || m.images))) return;
        work.recordMedia?.('image');
        if (
          photoSourceId !== undefined &&
          inputPhoto &&
          request.messages.some(
            (m) =>
              m.role === 'user' &&
              (m.image?.base64 === inputPhoto.base64 ||
                m.images?.some((image) => image?.base64 === inputPhoto.base64)),
          )
        )
          work.observeMedia?.({
            operation: 'photo_model',
            outcome: 'started',
            source: photoSourceId === work.messageId ? 'message' : 'reply',
          });
      },
    };
  }
  return {
    reserve,
    helperSummary: () => steps,
    helperFailure: () => helperFailure,
    async helper(
      client: LlmClient,
      request: LlmRequest,
      ids: readonly number[],
      protectedTokens: number,
      current: () => boolean,
      modelStep: ModelStep,
      onSend?: () => void,
      use?: import('../../contracts/token-breakdown').PurposeHint,
    ) {
      const proceed = () => current() && helperFailure === undefined;
      const perform = (send: SendLlmCall) => {
        const metered = client.inputMeter
          ? { ...request, [requestMeter]: client.inputMeter }
          : request;
        const admitted = reserve(metered, ids, { protect: protectedTokens }, use);
        if (typeof admitted !== 'object') return;
        if (!allow() || !proceed()) {
          admitted.cancelBeforeSend();
          return;
        }
        return send(async () => {
          const step = helperUsage.get(request) ?? [];
          if (!helperUsage.has(request)) steps.push(step);
          helperUsage.set(request, step);
          const slot = step.push({ input: null, output: null }) - 1;
          let result;
          try {
            result = await measureModelCall(admitted, client, request, modelStep, {
              current: proceed,
              ...(onSend && { onSend }),
            });
          } catch {
            result = { kind: 'error', code: 'network', message: 'Сбой модели помощника.' } as const;
          }
          if (result.kind === 'error' && result.code === 'rate_limit') helperFailure = 'rate_limit';
          if ('usage' in result) {
            step[slot] = result.usage;
            admitted.recordUsage(result.usage);
          }
          return result;
        }, admitted.cancelBeforeSend);
      };
      const scheduled = await scheduleLlmCall(
        admission,
        {
          signal: request.signal ?? work.signal,
          ...(work.route && work.route.kind !== 'initiative' ? { jobSignal: work.signal } : {}),
          current: proceed,
          ...(work.deadline === undefined ? {} : { deadline: work.deadline }),
        },
        perform,
      );
      if (scheduled.kind === 'ready') return scheduled.value;
      if (
        (scheduled.kind === 'llm_wait_timeout' && !onSend) ||
        scheduled.kind === 'llm_provider_paused'
      ) {
        helperFailure ??= scheduled.kind;
      }
    },
  };
}

/** Вызывается реестром родительского цикла, когда он выдаёт delegate. */
export function createJobDelegation(options: {
  work: QueueHandlerInput;
  client: LlmClient;
  attempts: ReturnType<typeof createJobModelAttempts>;
  materials: Pick<
    DelegationHost,
    'resolve' | 'visible' | 'allowedTools' | 'read' | 'readers' | 'verify' | 'dataVersion'
  >;
  unlimited?: boolean;
  profile?: HelperWindow;
  remainingTokens?: () => number;
  previousBranches?: number;
  inputLimit?: number;
  deadline?: number;
  principal: ToolContext;
  signal: AbortSignal;
  settings: Required<AgentLoopOptions>;
  isLoopCurrent: () => boolean;
  parentSteps: () => number;
  finalRequest: () => { request: LlmRequest; pending: readonly string[] };
}) {
  const { work, principal } = options;
  const auth = toolAuthorization(principal);
  if (
    !auth.allowed ||
    auth.value.scope.chatId !== work.scope.chatId ||
    auth.value.scope.generation !== work.scope.generation
  )
    throw new TypeError('Некорректная область делегирования.');
  const initial = options.finalRequest().request;
  const budget = delegationBudget(options.settings.maxSteps, !!options.profile, options.unlimited);
  const initialDeadline = work.deadline;
  const deadline = Math.min(initialDeadline ?? Infinity, options.deadline ?? Infinity);
  const reserveMs = Math.min(5000, Math.max(1, Math.ceil(options.settings.timeoutMs / 10)));
  const signal = AbortSignal.any([
    work.signal,
    options.signal,
    ...(!options.unlimited && options.profile && Number.isFinite(deadline)
      ? [AbortSignal.timeout(Math.max(0, Math.floor(deadline - performance.now() - reserveMs)))]
      : []),
  ]);
  // Между поручениями Пенёк может ждать основную модель. Очередь прибавляет
  // это время к сроку задания. Таймер ветви запускаем только при её назначении.
  function remaining() {
    const current = work.deadline;
    const extension =
      options.unlimited &&
      initialDeadline !== undefined &&
      current !== undefined &&
      Number.isFinite(initialDeadline)
        ? current - initialDeadline
        : 0;
    return deadline + extension - performance.now() - reserveMs;
  }
  const current = (ids: readonly number[]) =>
    !signal.aborted &&
    work.isCurrent() &&
    options.materials.visible(ids) &&
    options.isLoopCurrent();
  const diagnostics = new Map<number, DelegationDetails>();
  const branches = new Map<string, number>();
  const startedAt = new Map<number, number>();
  const adaptive = options.profile?.maxInput !== undefined;
  const limit = () => {
    const { request, pending } = options.finalRequest();
    return options.profile ? feedbackLimit(request, pending, options.inputLimit) : 4096;
  };
  function protect() {
    const final = options.finalRequest();
    return finalRequestReserve(
      final.request,
      final.pending,
      Math.max(4096, limit()),
      !!options.profile,
    );
  }
  function availableTokens() {
    if (!adaptive || !options.remainingTokens) return;
    return Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, options.remainingTokens() - protect()));
  }
  const execute = createDelegation({
    ...(options.client.runSteps && { runSteps: options.client.runSteps }),
    ...options.materials,
    ...(options.work.toolActivity && { activity: options.work.toolActivity.helper }),
    ...(options.unlimited && {
      unlimited: true,
      branchSignal() {
        const left = remaining();
        return Number.isFinite(left)
          ? AbortSignal.any([signal, AbortSignal.timeout(Math.max(0, Math.floor(left)))])
          : signal;
      },
    }),
    previousBranches: options.previousBranches ?? 0,
    ...(adaptive && options.remainingTokens && { remainingTokens: () => availableTokens()! }),
    ...(options.profile && { profile: options.profile }),
    sessionId: initial.sessionId,
    maxOutputTokens: initial.maxOutputTokens,
    signal,
    retry: options.settings,
    visible: current,
    takeHelperStep: (branch) =>
      budget.available(branch, options.parentSteps()) &&
      ((!options.profile && !options.unlimited) || remaining() > 0),
    assigned(id, branch) {
      branches.set(id, branch);
      startedAt.set(branch, performance.now());
    },
    consulted: (branch) => work.observer?.consulted(branch),
    finished(branch, result) {
      const started = budget.finish(branch);
      if (started) work.recordMetric?.('branch_finished', branch);
      const detail = diagnostics.get(branch);
      work.observer?.delegation(branch, {
        attempts: 0,
        estimated: 0,
        method: 'bytes',
        confirmed: 0,
        unknown: 0,
        consulted: false,
        ...(adaptive && {
          model: 'deepseek-v4.1-flash',
          compactions: 0,
          confirmedOutput: 0,
          unknownOutput: 0,
          durationMs: Math.max(0, Math.floor(performance.now() - startedAt.get(branch)!)),
        }),
        ...detail,
        state: !started && result.status === 'unavailable' ? 'denied' : result.status,
        ...(result.status === 'incomplete' &&
          result.incompleteReason && { incompleteReason: result.incompleteReason }),
        citations: result.citations.length,
      });
    },
    async attempt(request, ids, modelStep, compacting) {
      const { branch, step } = modelStep;
      const measurement = helperMeasurement(request, options.profile, availableTokens());
      if (!measurement.fits) return;
      const sent = () => {
        if (budget.sent(branch, step) && step === 0) work.recordMetric?.('branch_started', branch);
        const previous = diagnostics.get(branch);
        const fallbackReason = measurement.reason ?? previous?.fallbackReason;
        diagnostics.set(branch, {
          state: 'unavailable',
          citations: 0,
          consulted: false,
          attempts: (previous?.attempts ?? 0) + 1,
          unknown: (previous?.unknown ?? 0) + 1,
          confirmed: previous?.confirmed ?? 0,
          method: previous && previous.method !== measurement.method ? 'mixed' : measurement.method,
          estimated: (previous?.estimated ?? 0) + measurement.input,
          ...(adaptive && {
            compactions: (previous?.compactions ?? 0) + Number(!!compacting),
            confirmedOutput: previous?.confirmedOutput ?? 0,
            unknownOutput: (previous?.unknownOutput ?? 0) + 1,
            ...(fallbackReason && { fallbackReason }),
          }),
        });
      };
      const result = await options.attempts.helper(
        options.client,
        request,
        ids,
        protect(),
        () =>
          !request.signal?.aborted &&
          current(ids) &&
          (step > 0 || diagnostics.has(branch) || budget.available(branch, options.parentSteps())),
        modelStep,
        sent,
        compacting ? 'summary' : undefined,
      );
      const stats = diagnostics.get(branch);
      if (stats && result && 'usage' in result)
        diagnostics.set(branch, {
          ...stats,
          confirmed: stats.confirmed + (result.usage.input ?? 0),
          unknown: stats.unknown - Number(result.usage.input !== null),
          ...(adaptive &&
            result.usage.output !== null && {
              confirmedOutput: (stats.confirmedOutput ?? 0) + result.usage.output,
              unknownOutput: (stats.unknownOutput ?? 1) - 1,
            }),
        });
      return result;
    },
  });
  return {
    execute,
    branchOf: (id: string) => branches.get(id),
    consulted(details: string) {
      const branch = branches.get(details.slice('delegate:'.length));
      if (branch) work.observer?.consulted(branch);
    },
    feedbackLimit: limit,
    stepLimit: budget.limit,
    helperSteps: budget.used,
  };
}
