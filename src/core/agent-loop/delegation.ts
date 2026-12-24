import { localSteps } from './steps';
import { toolBatch } from '../../contracts/tool-activity';
import { setTimeout as delay } from 'node:timers/promises';
import type { AgentLoopOptions } from './types';
import type {
  RunModelSteps,
  LlmRequest,
  LlmResult,
  LlmToolCall,
  LlmToolDescription,
} from '../../llm/types';
import { toolMessageInputCost } from '../context/budget';
import type { ToolAccess } from '../../contracts/tool';
import type { ModelStep } from '../../contracts/chat-metrics';
import {
  checkedResult,
  empty,
  strings,
  type DelegateResult,
  type Material,
} from './delegation-result';
import { contextOperations, delegationContext, type HelperWindow } from './delegation-context';
import { operationKey, toolProgress } from './tool-progress';

export type { DelegateResult, Material } from './delegation-result';
type Read = Material | 'limit' | 'unverified_values' | undefined;
export interface BranchTools {
  readonly allowedTools: () => readonly (LlmToolDescription & { access: ToolAccess })[];
  readonly read: (
    call: LlmToolCall,
    signal: AbortSignal,
    fits: (text: string, ceiling?: number) => boolean,
  ) => Promise<Read>;
}

/** Все операции порта привязаны харнесом к исходному заданию, пользователю и поколению. */
export interface DelegationHost extends BranchTools {
  readonly runSteps?: RunModelSteps;
  readonly activity?: import('../../contracts/tool-activity').BeginTool;
  readonly previousBranches?: number;
  readonly unlimited?: boolean;
  readonly dataVersion?: () => string | number;
  readonly branchSignal?: () => AbortSignal;
  readonly signal: AbortSignal;
  readonly sessionId: string;
  readonly maxOutputTokens: number;
  readonly profile?: HelperWindow;
  /** Общий остаток после занятых попыток и резерва для ответа Пенька. */
  readonly remainingTokens?: () => number;
  readonly retry: Pick<
    Required<AgentLoopOptions>,
    'retryServerErrors' | 'retryDelayMs' | 'maxAttemptsPerStep'
  >;
  readonly resolve: (ref: string) => Material | undefined;
  readonly visible: (messageIds: readonly number[]) => boolean;
  readonly verify?: (signal: AbortSignal) => Promise<boolean>;
  readonly readers?: (
    sources: readonly string[],
    originals: ReadonlyMap<string, Material>,
  ) => BranchTools;
  readonly takeHelperStep: (branch: number) => boolean;
  readonly assigned?: (id: string, branch: number) => void;
  readonly finished?: (branch: number, result: DelegateResult) => void;
  readonly consulted?: (branch: number) => void;
  /** До запроса проверяет итоговый резерв и учитывает попытку в F4.6. */
  readonly attempt: (
    request: LlmRequest,
    messageIds: readonly number[],
    step: Extract<ModelStep, { executor: 'subagent' }>,
    compacting?: boolean,
  ) => Promise<LlmResult | undefined>;
}

interface Assignment {
  goal: string;
  sources: string[];
  tools: string[];
  output?: number;
}

function assignment(raw: string, expanded: boolean): Assignment | undefined {
  try {
    const a = JSON.parse(raw);
    if (
      !a ||
      Object.keys(a).some(
        (k) => !['goal', 'sources', 'tools', ...(expanded ? ['output'] : [])].includes(k),
      ) ||
      typeof a.goal !== 'string' ||
      !a.goal.trim() ||
      !strings(a.sources) ||
      !strings(a.tools) ||
      (a.output !== undefined && (!Number.isSafeInteger(a.output) || a.output <= 0))
    )
      return;
    return a;
  } catch {
    return;
  }
}

export const delegateDescription: LlmToolDescription = {
  name: 'delegate',
  description:
    'Поручить помощнику отдельный разбор выбранных материалов. Не более двух подзадач на обращение.',
  parameters: {
    type: 'object',
    additionalProperties: false,
    required: ['goal', 'sources', 'tools'],
    properties: {
      goal: { type: 'string' },
      sources: { type: 'array', items: { type: 'string' } },
      tools: { type: 'array', items: { type: 'string' } },
    },
  },
};

function readerSchemas(readers: BranchTools, names: readonly string[]) {
  return readers
    .allowedTools()
    .filter((t) => t.access === 'read' && t.name !== 'delegate' && names.includes(t.name))
    .map(({ name, description, parameters }) => ({ name, description, parameters }));
}

/** Один экземпляр на обращение. Повторы получают ранее запущенный Promise. */
export function createDelegation(host: DelegationHost) {
  const calls = new Map<string, { raw: string; result: Promise<DelegateResult> }>();
  const previous = new Map<
    string,
    { material: Material; branch: number; originals?: ReadonlyMap<string, Material> }
  >();

  async function run(
    id: string,
    task: Assignment,
    branch: number,
    signal: AbortSignal,
  ): Promise<DelegateResult> {
    const ids = new Set<number>();
    const adaptive = host.profile?.maxInput !== undefined;
    // По умолчанию оставляем место для нескольких чтений и их результатов.
    // Явный резерв поручения по-прежнему проверяется по полному окну.
    const defaultOutput =
      host.profile &&
      Math.min(
        host.profile.maxOutput,
        adaptive ? Math.max(1, Math.floor(host.profile.window / 5)) : 8192,
      );
    const context = delegationContext(
      {
        maxOutputTokens:
          defaultOutput === undefined
            ? Math.min(host.maxOutputTokens, 640)
            : (task.output ?? defaultOutput),
        // Родитель и параллельные ветви не продолжают сеансы друг друга у провайдера.
        sessionId: crypto.randomUUID(),
        signal,
      },
      task.goal,
      host.profile,
      host.unlimited,
      host.remainingTokens,
    );
    const readers = host.readers?.(task.sources, context.originals) ?? host;
    const schemas = () => readerSchemas(readers, task.tools);
    const granted = () => {
      const issued = schemas();
      return task.tools.every((name) => issued.some((t) => t.name === name));
    };
    const stopped = () => signal.aborted || !host.visible([...ids]) || (adaptive && !granted());
    function fail(status: DelegateResult['status'], gap?: string): DelegateResult {
      if (!adaptive || status === 'cancelled' || status === 'unavailable' || stopped())
        return empty(status, [...ids], gap);
      const partial = empty(status, [...ids], gap ?? 'Не хватает места или квоты для продолжения.');
      if (!context.selected.length) return partial;
      return {
        ...partial,
        answer: 'Проверены только выбранные выдержки.',
        citations: [...new Set(context.selected.map((e) => e.ref))],
        evidence: context.selected,
        originals: new Map(context.selected.map(({ ref }) => [ref, context.originals.get(ref)!])),
      };
    }
    if (!granted()) return fail('unavailable');
    const material: Material[] = [];
    for (const ref of new Set(task.sources)) {
      const prior = previous.get(ref);
      const source = ref.startsWith('delegate:') ? prior?.material : host.resolve(ref);
      if (!source || !host.visible(source.messageIds)) return fail('unavailable');
      material.push(source);
      if (prior) {
        host.consulted?.(prior.branch);
        // Только явно переданный вывод и только его основания. Остальные чтения закрыты.
        for (const [name, original] of prior.originals ?? [])
          if (!context.remember({ ...original, ref: ref + '/' + name })) return fail('limit');
      }
    }
    let pending: LlmRequest | undefined;
    let step = 0;
    const reads = new Map<string, { call: LlmToolCall; result: Read }>();
    const progress = host.unlimited ? toolProgress() : undefined;
    const completed = new Map<string, Read>();
    async function ask(input: LlmRequest, compacting = false): Promise<LlmResult | DelegateResult> {
      if (stopped()) return fail('cancelled');
      if (!host.takeHelperStep(branch)) return fail('limit');
      const ordinal = step;
      for (let attempt = 1; ; attempt++) {
        if (host.verify && !(await host.verify(signal))) return fail('cancelled');
        if (stopped()) return fail('cancelled');
        context.refresh();
        if (!compacting) input = context.adjust(input);
        if (!context.measure(input).fits) return fail('limit');
        const result = await host.attempt(
          input,
          [...ids],
          {
            executor: 'subagent',
            branch,
            step: ordinal,
          },
          compacting,
        );
        if (stopped()) return fail('cancelled');
        if (!result) return fail('limit');
        // Отказ в допуске запроса на сжатие оставляет номер следующего шага свободным.
        if (step === ordinal) step++;
        if (result.kind !== 'error') return result;
        if (result.code === 'cancelled') return fail('cancelled');
        if (result.code !== 'server' || !host.retry.retryServerErrors) {
          if (adaptive && context.selected.length)
            return {
              ...fail('incomplete', 'Провайдер не завершил проверку.'),
              incompleteReason: 'provider' as const,
            };
          return fail('unavailable');
        }
        if (attempt >= host.retry.maxAttemptsPerStep)
          return fail('limit', adaptive ? 'Повторная попытка у провайдера не удалась.' : undefined);
        try {
          await delay(host.retry.retryDelayMs, undefined, { signal });
        } catch {
          return fail('cancelled');
        }
      }
    }

    let recovering = false;
    let correction: 'unused' | 'pending' | 'used' = 'unused';
    const unverified = (): DelegateResult => ({
      ...fail('incomplete', 'Не удалось подтвердить значения или единицы расчёта по источникам.'),
      incompleteReason: 'unverified_values',
    });
    const runSteps = host.runSteps ?? localSteps;
    return runSteps<DelegateResult>(async () => {
      if (stopped()) return fail('cancelled');
      const request = pending ?? context.initial(material, schemas());
      if (!request) return fail('limit');
      if (!pending)
        for (const source of context.originals.values())
          for (const n of source.messageIds) ids.add(n);
      const result = await ask(request);
      if ('status' in result) return result;
      const correcting: boolean = correction === 'pending';
      if (correcting) {
        if (
          result.kind !== 'tool_calls' ||
          !result.calls.length ||
          result.calls.some((c) => c.name !== 'calculate')
        )
          return unverified();
        correction = 'used';
      }
      if (
        adaptive &&
        !recovering &&
        (result.kind === 'incomplete' ||
          (result.kind === 'empty' && result.finishReason === 'length'))
      ) {
        // Возврат к уже прочитанным основаниям без новых действий. Обрывок
        // недостоверного JSON не добавляем к подтверждённым фактам.
        recovering = true;
        const final = {
          ...request,
          system:
            request.system +
            ' Ответ оборвался. Верни краткий завершённый JSON по уже проверенным основаниям.',
        };
        delete final.tools;
        pending = final;
        return undefined;
      }
      if (result.kind === 'complete') {
        if (host.verify && !(await host.verify(signal))) return fail('cancelled');
        if (stopped()) return fail('cancelled');
        const out = checkedResult(result.text, context.originals, [...ids], !!host.profile);
        if (context.missing.size)
          return {
            ...out,
            status: 'incomplete',
            incompleteReason: 'missing_material',
            gaps: [...out.gaps, 'Часть материалов не поместилась.'],
          };
        if (out.status === 'complete') {
          const ref = 'delegate:' + id;
          const originals =
            out.originals &&
            new Map([...out.originals].filter(([name]) => out.citations.includes(name)));
          previous.set(ref, {
            branch,
            ...(originals && { originals }),
            material: {
              ref,
              text: JSON.stringify({
                answer: out.answer,
                gaps: out.gaps,
                citations: out.citations,
                corrections: out.corrections,
                ...(originals && {
                  sources: [...originals.keys()].map((name) => ref + '/' + name),
                }),
              }),
              messageIds: out.messageIds,
            },
          });
        }
        return out;
      }
      if (
        result.kind !== 'tool_calls' ||
        recovering ||
        !result.calls.length ||
        result.calls.length > toolBatch.helper ||
        new Set(result.calls.map((c) => c.id)).size !== result.calls.length
      )
        return {
          ...fail(
            'incomplete',
            result.kind === 'incomplete' ? 'Ответ помощника оборвался.' : 'Нет полного ответа.',
          ),
          incompleteReason:
            result.kind === 'incomplete' ||
            (result.kind === 'empty' && result.finishReason === 'length')
              ? 'interrupted'
              : 'no_result',
        };
      const issued = (call: LlmToolCall) => {
        const prior = reads.get(call.id)?.call;
        return (
          !!call.id &&
          request.tools?.some((t) => t.name === call.name) &&
          (!prior || (prior.name === call.name && prior.arguments === call.arguments))
        );
      };
      const version = progress && host.dataVersion?.();
      if (progress) {
        // Проверяем всю порцию до первого чтения, в том числе при смене версии.
        if (!result.calls.every(issued)) return fail('unavailable');
        const fresh = result.calls
          .filter((call) => !reads.has(call.id))
          .map((call) =>
            adaptive && ['context_status', 'compact_context'].includes(call.name)
              ? {
                  ...call,
                  arguments: JSON.stringify([context.originals.size, context.selected.length]),
                }
              : call,
          );
        if (!progress.advance(fresh, version)) {
          if (correcting) return unverified();
          // Не добавляем в историю вызовы без ответов. Для единственного итога
          // остаются уже проверенные материалы и обычный допуск с резервом.
          const final = { ...request };
          delete final.tools;
          pending = final;
          return undefined;
        }
      }
      const messages = [
        ...request.messages,
        { role: 'assistant' as const, toolCalls: result.calls },
      ];
      for (const call of result.calls) {
        if (stopped()) return fail('cancelled');
        if (!progress && !issued(call)) return fail('unavailable');
        const cached = reads.get(call.id);
        const local = host.profile && contextOperations.has(call.name);
        if (!local && !schemas().some((t) => t.name === call.name)) return fail('unavailable');
        const fits = (text: string, ceiling = Infinity) => {
          const wrapped = JSON.stringify({ ref: 'read:' + call.id, text });
          if (toolMessageInputCost(call.id, wrapped) > ceiling) return false;
          if (adaptive) return context.retainedBytes() + Buffer.byteLength(text) <= 8_388_608;
          const reply = { role: 'tool' as const, callId: call.id, text: wrapped };
          const candidate = { ...request, messages: [...messages, reply] };
          if (context.measure(candidate).fits) return true;
          // Отобранные предыдущие части можно заменить выдержками до следующего вызова.
          return (
            !!host.profile &&
            context.measure({ ...request, messages: [request.messages[0]!, reply] }).fits
          );
        };
        // В смешанной порции новый id повторного чтения получает прежнюю ссылку.
        const key = progress && !local && operationKey(call, version);
        let read = cached?.result ?? (key ? completed.get(key) : undefined);
        if (!read) {
          if (local) {
            const finish = host.activity?.(call.name);
            const text = context.internal(call, request);
            finish?.(text ? 'success' : 'denied');
            read = text ? { ref: 'read:' + call.id, text, messageIds: [] } : undefined;
          } else read = await readers.read(call, signal, fits);
          if (key) completed.set(key, read);
        }
        if (!cached) reads.set(call.id, { call, result: read });
        if (stopped()) return fail('cancelled');
        if (read === 'limit') return fail('limit');
        if (read === 'unverified_values' && call.name === 'calculate') {
          if (correction === 'used') return unverified();
          correction = 'pending';
          messages.push({
            role: 'tool',
            callId: call.id,
            text: JSON.stringify({
              error: 'unverified_values',
              instruction:
                'Один раз исправь расчёт. Сверь ref, точную цитату с числом, единицы и операцию. Для промежуточного результата используй его quote. Не используй неподтверждённое число.',
            }),
          });
          continue;
        }
        if (!read || read === 'unverified_values' || !host.visible(read.messageIds))
          return fail('unavailable');
        const reply = {
          role: 'tool' as const,
          callId: call.id,
          text: local ? read.text : JSON.stringify({ ref: read.ref, text: read.text }),
        };
        if (
          !host.profile &&
          !context.measure({ ...request, messages: [...messages, reply] }).fits
        ) {
          context.missing.add(read.ref);
          reply.text = JSON.stringify({ incomplete: true });
        } else if (!local) {
          if (!context.remember(read)) return fail('limit');
          context.completed(read.ref, call.name);
          for (const n of read.messageIds) ids.add(n);
        }
        messages.push(reply);
      }
      const tools =
        correction === 'pending'
          ? schemas().filter((t) => t.name === 'calculate')
          : context.schemas(schemas());
      const next = { ...request, messages, tools };
      pending = await context.reduce(next, tools, async (note) => {
        const summary = await ask(note, true);
        return 'kind' in summary && summary.kind === 'complete' ? summary.text : undefined;
      });
      return undefined;
    });
  }

  return (call: LlmToolCall): Promise<DelegateResult> => {
    if (call.name !== 'delegate' || !call.id || host.signal.aborted)
      return Promise.resolve(empty('unavailable'));
    const existing = calls.get(call.id);
    if (existing) {
      if (existing.raw !== call.arguments) return Promise.resolve(empty('unavailable'));
      if (host.profile?.maxInput === undefined) return existing.result;
      return existing.result
        .then(async (value) => {
          if (host.verify && !(await host.verify(host.signal))) return empty('cancelled');
          return !host.signal.aborted && host.visible(value.messageIds)
            ? value
            : empty('cancelled');
        })
        .catch(() => empty('cancelled'));
    }
    const branch = [1, 2].filter((n) => !((host.previousBranches ?? 0) & n))[calls.size];
    if (branch === undefined) return Promise.resolve(empty('limit'));
    const task = assignment(call.arguments, !!host.profile);
    if (!task) return Promise.resolve(empty('unavailable'));
    const signal = host.branchSignal?.() ?? host.signal;
    if (signal.aborted) return Promise.resolve(empty('cancelled'));
    host.assigned?.(call.id, branch);
    const result = new Promise<DelegateResult>((resolve) => {
      let finished = false;
      const finish = (value: DelegateResult) => {
        if (finished) return;
        finished = true;
        signal.removeEventListener('abort', cancel);
        try {
          host.finished?.(branch, value);
          resolve(value);
        } catch {
          resolve(empty('unavailable'));
        }
      };
      const cancel = () => finish(empty('cancelled'));
      signal.addEventListener('abort', cancel, { once: true });
      Promise.resolve()
        .then(() => run(call.id, task, branch, signal))
        .then(async (value) => {
          // При остановке уже отобранные выдержки требуют такой же проверки,
          // как готовый ответ. У источника мог истечь доступ за время запроса.
          if (
            host.profile?.maxInput !== undefined &&
            value.status !== 'complete' &&
            value.originals &&
            ((host.verify && !(await host.verify(signal))) ||
              signal.aborted ||
              !host.visible(value.messageIds))
          )
            return empty('cancelled');
          return value;
        })
        .then(finish, () => finish(empty(signal.aborted ? 'cancelled' : 'unavailable')));
    });
    calls.set(call.id, { raw: call.arguments, result });
    return result;
  };
}
