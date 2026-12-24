import { localSteps } from './steps';
import { toolBatch } from '../../contracts/tool-activity';
import { requestMeter } from '../../contracts/request-meter';
import type { LlmClient, LlmRequest, LlmMessage, LlmToolCall, RequestMeter } from '../../llm/types';
import { operationKey, toolProgress } from './tool-progress';
import { responseRecovery, type ReplyBudget } from './response-recovery';
import { agentError } from './errors';
import { createAttemptSummary } from './summary';
import { loopOptions, parseAttempt, prepareLoopInput } from './validation';
import type { ParsedAttempt } from './validation';
import type { LlmAdmission, SendLlmCall } from '../llm-admission';
import { measureModelCall } from '../model-measurement';
import type {
  AgentLoop,
  CalculationResult,
  LoopTools,
  AgentLoopInput,
  AgentLoopOptions,
  AgentLoopOutcome,
  AgentLoopExecution,
  AttemptAdmission,
} from './types';

type Stop = { readonly kind: 'cancelled' | 'deadline_exceeded' };

function stepGuidance(step: number, limit: number, files: boolean) {
  const finish = !Number.isFinite(limit)
    ? 'Если данных достаточно, дай итоговый ответ. Иначе получи недостающие сведения. Не повторяй уже выполненные операции.'
    : step >= limit
      ? 'Последний шаг. Дай итоговый ответ сейчас или выбери одно доступное завершающее действие. Если данных мало, скажи, чего не хватает. Новых вычислений и чтений уже не будет.'
      : `Шаг ${step} из ${limit}. Если данных достаточно, отвечай сейчас. Оставь последний шаг для ответа. Объедини необходимые вычисления в один вызов.`;
  return (
    '\n' + finish + (files ? ' Длинный текст напиши целиком, сервис сам подготовит вложение.' : '')
  );
}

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
    readonly deadline?: number | undefined;
    readonly pauseForModel?: () => () => number;
    readonly afterAttempt?: (signal: AbortSignal) => Promise<boolean>;
    readonly jobSignal?: AbortSignal;
    readonly current: () => boolean;
  },
  verifyInput?: (signal: AbortSignal) => Promise<boolean>,
  budget?: { readonly meter?: RequestMeter; readonly reply?: ReplyBudget },
): AgentLoop {
  const meter = budget?.meter;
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
      let retryChoice: 'file' | 'single' | 'used' | undefined;
      const recovery = responseRecovery(tools?.recovery, budget?.reply);
      const finish = (
        outcome:
          AgentLoopOutcome | Omit<Extract<AgentLoopExecution, { kind: 'recap_action' }>, 'summary'>,
      ): AgentLoopExecution => {
        if (
          outcome.kind !== 'complete' &&
          outcome.kind !== 'recap_action' &&
          outcome.kind !== 'cancelled' &&
          outcome.kind !== 'refused' &&
          recovery.hasPrefix() &&
          !prepared.signal?.aborted &&
          (!tools || tools.current())
        ) {
          outcome = recovery.interrupted() ?? outcome;
        }
        return Object.freeze({
          ...outcome,
          ...(contextRecovery &&
            outcome.kind !== 'recap_action' && { contextRecovery: true as const }),
          summary: {
            ...summary.snapshot(Math.max(0, performance.now() - started), tools?.helperSummary?.()),
            ...recovery.report(outcome.kind === 'complete'),
            ...(retryChoice && { mixedToolCalls: true as const }),
            ...(outcome.kind === 'error' && { errorCode: outcome.code }),
            ...(outcome.kind === 'attempt_limit' && { errorCode: outcome.lastErrorCode }),
          },
        });
      };
      const finishAnswer = ({ text, fromModel }: { text: string; fromModel?: true }) =>
        finish({ kind: 'complete', text, ...(fromModel && { fromModel }) });
      let prepared: AgentLoopInput & Pick<LlmRequest, typeof requestMeter>;
      try {
        prepared = { ...prepareLoopInput(input), ...(meter && { [requestMeter]: meter }) };
      } catch {
        return finish(agentError('invalid_input'));
      }
      if (prepared.signal?.aborted) return finish({ kind: 'cancelled' });
      const controller = new AbortController();
      let deadline = started + config.timeoutMs;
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
      const callModel = async (request: LlmRequest) => {
        if (!scheduling?.pauseForModel) return invoke(request);
        const resume = scheduling.pauseForModel();
        clearTimeout(deadlineTimer);
        try {
          return await invoke(request);
        } finally {
          deadline += resume();
          if (!stopped) armDeadline();
        }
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
        const progress = toolProgress();
        let catalogRetry: 'offered' | 'used' | undefined;
        const completedReads = new Map<string, ReturnType<LoopTools['execute']>>();
        const safeCurrent = () => !tools || tools.current();
        const stillAllowed = () =>
          !controller.signal.aborted && safeCurrent() && (scheduling?.current() ?? true);
        let compact: LlmRequest | undefined;
        let repairingSection = false;
        let recoveryTried = false;
        let compactContinues = false;
        // До отправки провайдеру шаг ещё не потрачен, после попытки — потрачен.
        const stepLimit = () => tools?.stepLimit?.() ?? config.maxSteps;
        const lastRequest = (afterAttempt: boolean) =>
          parentStep + Number(afterAttempt) + (tools?.helperSteps() ?? 0) + 1 >= stepLimit();
        async function prepareFinal(
          afterAttempt: boolean,
          recovery = true,
          providerRefused = false,
        ) {
          if (
            compact ||
            (recovery && recoveryTried) ||
            !safeCurrent() ||
            parentStep + Number(afterAttempt) + (tools?.helperSteps() ?? 0) >= stepLimit()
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
        const runSteps = client.runSteps ?? localSteps;
        return await runSteps<AgentLoopExecution>(async () => {
          if (checkStopped() || !safeCurrent()) return finish(stopped ?? { kind: 'cancelled' });
          let system = prepared.system;
          const advice = compact ? undefined : progress.advice(tools?.dataVersion);
          if (retryChoice === 'file') {
            system +=
              '\nВ предыдущем ходе действия не выполнялись. Для отправки файла вызови только create_file. Для уточнения или отказа ответь текстом.';
          } else if (retryChoice === 'single') {
            system +=
              '\nВызовы последнего шага отклонены целиком. Завершающее действие нельзя совмещать с другими. Вызови только один инструмент или ответь текстом. Не повторяй уже выполненные действия.';
          } else if (advice) {
            system += advice.text;
          } else if (
            !compact &&
            tools?.readyForAnswer &&
            tools.recovery &&
            transcript.at(-1)?.role === 'tool'
          ) {
            system += stepGuidance(
              parentStep + tools.helperSteps() + 1,
              stepLimit(),
              !!tools.fileCreation,
            );
          }
          const available = advice?.final
            ? undefined
            : compact
              ? compact.tools
              : tools
                ? await Promise.race([
                    tools.schemas({ ...prepared, system, messages: transcript }),
                    halted.then(() => undefined),
                  ])
                : undefined;
          const offered =
            retryChoice === 'file'
              ? available?.filter((tool) => tool.name === 'create_file')
              : !compact && tools?.readyForAnswer && lastRequest(false)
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
            system,
            messages: structuredClone(transcript),
            ...(offered?.length ? { tools: structuredClone(offered) } : {}),
            maxOutputTokens: prepared.maxOutputTokens,
            sessionId: prepared.sessionId,
            signal: controller.signal,
          };
          const decorated = compact
            ? { ...compact, signal: controller.signal }
            : (decorateRequest?.(base) ?? base);
          const projected =
            tools?.optimize && !compact
              ? await tools.optimize(
                  decorated,
                  parentStep + tools.helperSteps(),
                  !lastRequest(false),
                )
              : decorated;
          if (checkStopped() || !safeCurrent()) return finish(stopped ?? { kind: 'cancelled' });
          const request = recovery.reserve(projected);
          // Оставляем результаты всей порции и данные текущего раздела.
          // Как и при точном повторе, этот ход может завершиться только текстом.
          if (advice?.final) {
            compact = request;
            compactContinues = false;
          }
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
                  attempts++;
                  stepAttempts++;
                  const value = await measureModelCall(
                    reservation,
                    client,
                    request,
                    { executor: 'main', step: parentStep },
                    { current: stillAllowed, invoke: callModel },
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
          const restored = repairingSection ? undefined : tools?.fileCreation?.restore?.(request);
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
              return undefined;
            if (contextRecovery && scheduled.value.kind === 'cancelled' && !checkStopped())
              return finish({ kind: 'context_limit' });
            return finish(scheduled.value);
          }
          const result = await Promise.race([scheduled.value.pending, halted]);
          const after = checkStopped();
          if (after) return finish(after);
          if (!restored) summary.recordUsage(result.usage);
          // Квитанция учтена, место у провайдера освобождено. До сверки доступа
          // нельзя начинать следующий вызов или исполнять действия из ответа.
          if (scheduling?.afterAttempt) {
            const ready = await scheduling.afterAttempt(controller.signal);
            if (checkStopped() || !ready || !scheduling.current())
              return finish(stopped ?? { kind: 'cancelled' });
          }
          const outcome = result.outcome;
          if (repairingSection) {
            // Это единственная попытка. Даже серверный сбой или новый
            // вызов инструмента нельзя превращать в очередной запрос.
            if (!safeCurrent()) return finish({ kind: 'cancelled' });
            if (outcome.kind !== 'complete') return finish(outcome);
            return tools?.longTask?.needsSectionText?.(outcome.text)
              ? finish(agentError('invalid_response'))
              : finish({ ...outcome, fromModel: true });
          }
          if (outcome.kind === 'complete' && tools?.longTask?.needsSectionText?.(outcome.text)) {
            if (!safeCurrent()) return finish({ kind: 'cancelled' });
            if (parentStep + 1 + tools.helperSteps() >= stepLimit())
              return finish({ kind: 'step_limit' });
            // Повторяем только формулировку. Сохраняем доверенный снимок
            // этапа и уже полученные результаты, не копируем ошибочный ответ.
            const retry = {
              ...request,
              system:
                request.system +
                '\nВ ответе есть служебная разметка или ссылка на отсутствующую часть документа. Инструменты отключены. Верни только текст по исходным данным и уже полученным результатам. В едином итоговом документе раскрой все результаты целиком, включая расписание по интервалам и таблицы, вместо ссылок на рабочие разделы. Не пиши вызовы и не имитируй действия.',
            };
            delete retry.tools;
            compact = retry;
            compactContinues = false;
            repairingSection = true;
            parentStep++;
            stepAttempts = 0;
            return undefined;
          }
          if (!calls && tools?.recovery && safeCurrent()) {
            const next = await Promise.race([
              recovery.next(
                result,
                request,
                controller.signal,
                parentStep + 1 + tools.helperSteps() < stepLimit() &&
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
              return undefined;
            }
          }
          if (outcome.kind === 'error' && outcome.code === 'context_length') {
            if ((await prepareFinal(true, true, true)) === true) return undefined;
            return finish({ kind: 'context_limit' });
          }
          if (tools && !safeCurrent())
            return finish({ kind: contextRecovery ? 'context_limit' : 'cancelled' });
          if (tools && calls) {
            if (
              !calls.length ||
              calls.length > toolBatch.main ||
              new Set(calls.map((c) => c.id)).size !== calls.length ||
              calls.some(
                (c) => !c.id || typeof c.name !== 'string' || typeof c.arguments !== 'string',
              )
            )
              return finish(agentError('invalid_response'));
            const issued = (call: LlmToolCall) => offered?.some((t) => t.name === call.name);
            const terminal = calls.find(
              (call) =>
                tools.recapToolNames?.includes(call.name) ||
                tools.reminderToolNames?.includes(call.name) ||
                tools.actionToolNames?.includes(call.name) ||
                (tools.longTask && ['start_long_task', 'ask_task_author'].includes(call.name)) ||
                (tools.fileCreation && call.name === 'create_file') ||
                call.name === 'respond_topic' ||
                call.name === 'respond_to',
            );
            const terminalCall = terminal && issued(terminal) ? terminal : undefined;
            const lastStep = parentStep + 1 + tools.helperSteps() >= stepLimit();
            if (retryChoice === 'single' || retryChoice === 'file') {
              if (calls.length !== 1 || !calls.every(issued))
                return finish(agentError('mixed_tool_calls'));
              retryChoice = 'used';
            }
            if (terminal && calls.length !== 1) {
              if (retryChoice || compact || lastStep || tools.initiative || !calls.every(issued))
                return finish(agentError('mixed_tool_calls'));
              retryChoice =
                tools.fileCreation &&
                calls.length === 2 &&
                calls.some((c) => c.name === 'create_file') &&
                calls.every((c) => ['create_file', 'respond_topic', 'respond_to'].includes(c.name))
                  ? 'file'
                  : 'single';
              // Для восстановления создания файла достаточно воспроизвести форму конфликта.
              tools.fileCreation?.observe(
                request,
                calls.map(({ name }, i) => ({
                  name,
                  id: String(i),
                  arguments: '{}',
                })),
              );
              parentStep++;
              tools.onToolChoiceRetry?.(parentStep);
              stepAttempts = 0;
              return undefined;
            }
            // Некоторые действия возвращают квитанцию в историю. Новый id не разрешает
            // повторить их при исправлении выбора, даже если схема ещё доступна.
            if (retryChoice && terminalCall) {
              for (const { call } of executions.values()) {
                if (
                  call.name === terminalCall.name &&
                  operationKey(call) === operationKey(terminalCall)
                )
                  return finish(agentError('mixed_tool_calls'));
              }
            }
            tools.fileCreation?.observe(request, calls);
            if (lastStep && !terminalCall) return finish({ kind: 'step_limit' });
            const track = !Number.isFinite(stepLimit()) && !terminalCall;
            const version = track ? tools.dataVersion?.() : undefined;
            const invalidRetry =
              catalogRetry === 'offered' &&
              (calls.length !== 1 || calls[0]?.name !== 'run_code' || !calls.every(issued));
            if (catalogRetry === 'offered') catalogRetry = 'used';
            if (invalidRetry || (track && !progress.advance(calls, version))) {
              // Повтор каталога не выполняем. Единственный дополнительный ход
              // использует выданное чтение и обычную проверку квоты и доступа.
              if (
                !catalogRetry &&
                !compact &&
                !tools.initiative &&
                !lastStep &&
                calls.length === 1 &&
                calls.every(issued)
              ) {
                const hint = tools.catalogRetry?.(calls[0]!);
                const reads = request.tools?.filter((t) => t.name === 'run_code');
                if (hint && reads?.length && offered?.some((t) => t.name === 'run_code')) {
                  catalogRetry = 'offered';
                  compact = { ...request, system: request.system + hint, tools: reads };
                  compactContinues = true;
                  parentStep++;
                  tools.onToolChoiceRetry?.(parentStep);
                  stepAttempts = 0;
                  return undefined;
                }
              }
              // Предыдущий результат уже есть в истории. Никаких новых действий.
              const finalRequest = {
                ...request,
                system:
                  request.system +
                  '\nНовых данных нет. Дай итог по уже полученным результатам. Если данных мало, обозначь ограничение.',
              };
              delete finalRequest.tools;
              compact = finalRequest;
              compactContinues = false;
              parentStep++;
              stepAttempts = 0;
              return undefined;
            }
            if (compact && compactContinues) {
              transcript.splice(0, transcript.length, ...compact.messages);
              compact = undefined;
            }
            // Сжатая личная история может занимать меньше сообщений, чем исходная.
            // Добавляем к показанному запросу только новую порцию.
            const batchStart = transcript.length;
            transcript.push({ role: 'assistant', toolCalls: calls });
            const calculations: CalculationResult[] = [];
            const pendingIds = calls.map((c) => c.id);
            const batchRequest = () => ({
              ...request,
              messages: [...request.messages, ...transcript.slice(batchStart)],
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
              const key =
                track && offered?.some((t) => t.name === call.name)
                  ? operationKey(call, version)
                  : undefined;
              const text = (key && completedReads.get(key)) || tools.execute(call, offered ?? []);
              if (key) completedReads.set(key, text);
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
                if ((await prepareFinal(true)) === true) return undefined;
                return finish({ kind: 'context_limit' });
              }
              for (const [index, call] of batch.entries()) {
                let output = results[index]!;
                if (typeof output !== 'string' && output.kind === 'calculation') {
                  calculations.push(output);
                  output = output.text;
                }
                if (typeof output !== 'string') {
                  if (call !== terminalCall || output.kind === 'tool_overflow')
                    return finish(agentError('invalid_response'));
                  if (output.kind === 'task_handled')
                    return tools.longTask &&
                      ['start_long_task', 'ask_task_author'].includes(call.name)
                      ? finish({ kind: 'complete', text: '' })
                      : finish(agentError('invalid_response'));
                  if (output.kind === 'action_answer')
                    return tools.actionToolNames?.includes(call.name) &&
                      tools.actionAnswer?.()?.text === output.text
                      ? finishAnswer(output)
                      : finish(agentError('invalid_response'));
                  if (output.kind === 'file_answer')
                    return call.name === 'create_file' && tools.fileCreation
                      ? finishAnswer(output)
                      : finish(agentError('invalid_response'));
                  if (output.kind === 'reminder_handled')
                    return tools.reminderToolNames?.includes(call.name)
                      ? finish({ kind: 'complete', text: '' })
                      : finish(agentError('invalid_response'));
                  if (output.kind === 'addressed_answer')
                    return call.name === 'respond_to'
                      ? finish({
                          kind: 'complete',
                          text: output.text,
                          recipient: output.target,
                          fromModel: true,
                        })
                      : finish(agentError('invalid_response'));
                  if (output.kind === 'topic_answer')
                    return call.name === 'respond_topic'
                      ? finishAnswer(output)
                      : finish(agentError('invalid_response'));
                  return finish({ kind: 'recap_action', action: output });
                }
                if (compact)
                  return finish({ kind: contextRecovery ? 'context_limit' : 'step_limit' });
                transcript.push({ role: 'tool', callId: call.id, text: output });
              }
              tools.beginBatch(batchRequest(), pendingIds.slice(i), parentStep + 1, isLoopCurrent);
            }
            if (track) progress.calculations(calculations, calls.length, version);
            if (tools.readyForAnswer?.(lastRequest(true))) {
              const final = await prepareFinal(true, false);
              if (final === true) return undefined;
              if (final === 'context_limit') return finish({ kind: 'context_limit' });
            }
            if (lastStep) return finish({ kind: 'step_limit' });
            parentStep++;
            stepAttempts = 0;
            return undefined;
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
            return undefined;
          }
          if (outcome.kind === 'complete') return finish({ ...outcome, fromModel: true });
          return finish(contextRecovery ? { kind: 'context_limit' } : outcome);
        });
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
