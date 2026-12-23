import { createHash, randomUUID } from 'node:crypto';
import type { ChatId, ConnectionScope } from '../contracts';
import type {
  AuthoredReply,
  PersonaReplies,
  ReplyRequest,
  WordingMeasurement,
} from '../contracts/persona-reply';
import type { VersionRef } from '../contracts/versioning';
import {
  completeShortReply,
  fitReply,
  replyAllowance,
  type ReplyWindow,
} from '../core/agent-loop/short-reply';
import { deepSeekWindow } from '../core/context/model-window';
import { scheduleLlmCall, type LlmAdmission } from '../core/llm-admission';
import { measureModelCall } from '../core/model-measurement';
import {
  prepareWording,
  protectedDrawingFact,
  renderWording,
  samePersona,
} from '../core/personas/reply';
import type { LlmClient } from '../llm/types';
import { lifecycleBackend } from '../storage/lifecycle-store';
import { personaWordings } from '../storage/persona-wordings';
import { tokenBudgetStore } from '../storage/token-budget-store';

type Outcome = WordingMeasurement['outcome'];

const fails = {
  unavailable: 'Модель сейчас недоступна. Не удалось сформулировать ответ.',
  invalid: 'Модель не вернула допустимый ответ.',
  quota: 'Для ответа не хватает доступной квоты модели.',
};

interface Options {
  storage: object;
  client: LlmClient;
  replyWindow?: ReplyWindow;
  signal: AbortSignal;
  group: (id: ChatId) => boolean;
  sessionId: (scope: ConnectionScope) => string;
  admission?: LlmAdmission;
  disclosed?: (scope: ConnectionScope) => boolean;
  measure?: (value: WordingMeasurement) => void;
}

// Проверка возможности подписи до платного действия. Полный резерв заранее не требуется.
export function canCaptionImage(
  storage: object,
  scope: ConnectionScope,
  group: boolean,
  kind: 'imageCaption' | 'editCaption',
) {
  const persona = personaWordings(storage).persona(scope);
  const { request } = prepareWording({ kind, text: '' }, persona);
  const remaining = tokenBudgetStore(storage).read(scope, group, Date.now()).total.remaining;
  return !!fitReply({ ...request, sessionId: 'caption' }, deepSeekWindow, Number(remaining));
}

export function createPersonaReplies(options: Options): PersonaReplies {
  const cache = personaWordings(options.storage);
  const budget = tokenBudgetStore(options.storage);
  const lifecycle = lifecycleBackend(options.storage);
  const pending = new Map<string, Promise<string | undefined>>();
  return async (input: ReplyRequest) => {
    const start = performance.now();
    const signal = input.signal ? AbortSignal.any([options.signal, input.signal]) : options.signal;
    const active = () => {
      try {
        return !signal.aborted && input.current?.() !== false;
      } catch {
        return false;
      }
    };
    if (!active()) return;
    let outcome: Outcome = 'cancelled';
    let waitMs = 0,
      modelMs = 0;
    let failure: keyof typeof fails = 'unavailable';
    let retryable = false;
    let inputTokens: number | null = null,
      outputTokens: number | null = null;
    let version: VersionRef | null = null;
    let scope: ConnectionScope;
    let privateInput = false;
    const current = () => {
      try {
        return (
          active() &&
          scope.chatId === input.chatId &&
          (!privateInput || options.disclosed?.(scope) !== false) &&
          samePersona(version, cache.persona(scope)?.ref ?? null)
        );
      } catch {
        return false;
      }
    };
    function reply(text: string, origin: AuthoredReply['origin']): AuthoredReply | undefined {
      if (current()) return { text, origin, chatId: input.chatId, version, current };
    }
    function failed(cause: keyof typeof fails) {
      outcome = cause;
      // Отказ оформления не должен заменить уже подготовленный текст или
      // подтверждённую причину перехода к нему.
      if (input.kind === 'imageCaption' || input.kind === 'editCaption')
        return reply('', 'technical');
      if (input.kind === 'documentFallback') return reply(input.text, 'technical');
      // Здесь известен проверенный отказ до загрузки. Сбой оформления не отменяет срок.
      if (input.kind === 'documentLimit')
        return reply(`${fails[cause]} ${input.text}`, 'technical');
      const fact = protectedDrawingFact(input);
      if (fact) return reply(`${fact} ${fails[cause]}`, 'technical');
      const technical = reply(fails[cause], 'technical');
      return technical && input.singleAttempt && retryable
        ? { ...technical, retryableWording: true as const }
        : technical;
    }
    try {
      scope = input.scope ?? lifecycle.current(input.chatId, true);
      if (scope.chatId !== input.chatId) return;
      const persona = cache.persona(scope);
      version = persona?.ref ?? null;
      const mayDisclose = input.kind !== 'intro' && options.disclosed?.(scope) !== false;
      const card = mayDisclose || persona?.starterId ? persona : null;
      const question = input.kind === 'searchNotCalled' || input.kind === 'searchClarify';
      if (question && input.context && !mayDisclose) return;
      privateInput = !!((card && !card.starterId) || (question && input.context));
      const data = prepareWording(input, card);
      const draft = {
        ...data.request,
        signal,
        sessionId: options.sessionId(scope),
      };
      const key =
        input.key &&
        createHash('sha256')
          .update(
            JSON.stringify([
              draft.sessionId,
              input.kind,
              input.key,
              ...(input.submission ? [input.submission] : []),
              input.text,
              input.context,
              version,
              card?.ref ?? null,
            ]),
          )
          .digest('hex');
      const generate = async () => {
        let calls = 0;
        const sendPart: Parameters<typeof completeShortReply>[1] = async (part) => {
          if (!current()) return;
          const attempt = 'wording:' + randomUUID();
          const waiting = performance.now();
          const admitted = await scheduleLlmCall(options.admission, { signal, current }, (send) => {
            const now = Date.now();
            const group = options.group(scope.chatId);
            const fitted = fitReply(
              part,
              options.replyWindow ?? deepSeekWindow,
              replyAllowance(budget.read(scope, group, now), !!input.initiative),
            );
            if (!fitted) return null;
            const { input: estimated, request } = fitted;
            if (
              !budget.reserve(
                scope,
                group,
                {
                  key: attempt,
                  purpose: input.initiative ? 'initiative' : 'direct',
                  input: estimated,
                  output: request.maxOutputTokens,
                },
                now,
              )
            )
              return null;
            const meter = budget.meter(scope, attempt);
            return send(async () => {
              const generating = performance.now();
              waitMs += Math.round(generating - waiting);
              try {
                return await measureModelCall(meter, () => options.client.complete(request));
              } catch (error) {
                retryable = !signal.aborted;
                throw error;
              } finally {
                modelMs += Math.round(performance.now() - generating);
              }
            }, meter.cancelBeforeSend);
          });
          if (admitted.kind !== 'ready') {
            retryable =
              admitted.kind === 'llm_wait_timeout' || admitted.kind === 'llm_provider_paused';
            waitMs += Math.round(performance.now() - waiting);
            return;
          }
          if (!admitted.value) {
            failure = 'quota';
            return;
          }
          const response = await admitted.value;
          if ('usage' in response) {
            budget.reconcile(scope, attempt, response.usage);
            const total = (prior: number | null, count: number | null) =>
              count === null || (calls && prior === null) ? null : (prior ?? 0) + count;
            inputTokens = total(inputTokens, response.usage.input);
            outputTokens = total(outputTokens, response.usage.output);
            calls++;
          }
          return current() ? response : undefined;
        };
        const response = input.singleAttempt
          ? await sendPart(draft)
          : await completeShortReply(draft, sendPart);
        if (!response || !current()) return;
        retryable =
          response.kind === 'empty' ||
          response.kind === 'incomplete' ||
          (response.kind === 'complete' && !response.text.trim()) ||
          (response.kind === 'error' &&
            ['server', 'network', 'timeout', 'rate_limit'].includes(response.code));
        if (response.kind !== 'complete') {
          failure = response.kind === 'error' ? 'unavailable' : 'invalid';
          return;
        }
        return response.text;
      };
      let template: string | undefined;
      let replay = false;
      if (key) {
        const claim = cache.reserve(scope, key, input.reconcileOnly === true, Date.now());
        if (claim.kind === 'missing') return;
        if (claim.kind === 'stored') {
          replay = true;
          template = claim.value;
        } else if (claim.kind === 'pending') {
          const activeCall = pending.get(key);
          if (!activeCall) return data.caption ? failed('unavailable') : undefined;
          replay = true;
          template = await activeCall;
        } else {
          const call = generate();
          pending.set(key, call);
          try {
            template = await call;
          } finally {
            pending.delete(key);
            const valid = template && renderWording(data, template) && current();
            // Пустая строка фиксирует пропуск необязательной подписи. После сбоя её не заказываем снова.
            cache.finish(scope, key, valid ? template : data.caption ? '' : undefined);
          }
        }
      } else {
        if (input.reconcileOnly) return;
        template = await generate();
      }
      if (!current()) return;
      if (template === undefined) return failed(failure);
      const text = renderWording(data, template);
      if (!text) return failed('invalid');
      outcome = replay ? 'replay' : 'model';
      return reply(text, 'model');
    } catch {
      return failed('unavailable');
    } finally {
      try {
        options.measure?.({
          outcome,
          waitMs,
          modelMs,
          durationMs: Math.round(performance.now() - start),
          inputTokens,
          outputTokens,
          version: version?.version ?? null,
        });
      } catch {
        /* Сбой записи метрик не должен менять результат публикации. */
      }
    }
  };
}
