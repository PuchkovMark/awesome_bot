import { requestMeter } from '../../contracts/request-meter';
import type { LlmRequest, LlmResult, RequestMeter } from '../../llm/types';
import { estimateRequestInput } from '../context/budget';
import { fitModelWindow } from '../context/model-window';
import { appendContinuation } from './response-recovery';

export interface ReplyWindow {
  readonly window: number;
  readonly maxOutput: number;
  readonly meter?: () => RequestMeter;
}

type Balance = { remaining: number | bigint };

export function replyAllowance(
  budget: { total: Balance; initiative: Balance | null },
  initiative: boolean,
) {
  const left = Number(budget.total.remaining);
  return initiative ? Math.min(left, Number(budget.initiative?.remaining ?? 0)) : left;
}

type Draft = Omit<LlmRequest, 'maxOutputTokens' | 'tools'>;

/** Короткий формат сообщения не ограничивает совместный выход с рассуждениями. */
export function fitReply(draft: Draft, policy: ReplyWindow, remaining: number) {
  const request: LlmRequest = {
    ...draft,
    ...(policy.meter && { [requestMeter]: policy.meter() }),
    maxOutputTokens: policy.maxOutput,
  };
  const input = estimateRequestInput(request);
  const maxOutputTokens = fitModelWindow({
    window: policy.window,
    input,
    maxOutput: policy.maxOutput,
    requestedOutput: policy.maxOutput,
    remaining: Math.min(policy.window, remaining),
  });
  if (maxOutputTokens) return { input, request: { ...request, maxOutputTokens } };
}

/** Восстановление касается только текста. Уже исполненное действие сюда не передаётся. */
export async function completeShortReply(
  draft: Draft,
  send: (part: Draft) => Promise<LlmResult | undefined>,
) {
  const first = await send(draft);
  if (
    !first ||
    draft.signal?.aborted ||
    (first.kind !== 'incomplete' && !(first.kind === 'empty' && first.finishReason === 'length'))
  )
    return first;
  const prefix = first.kind === 'incomplete' ? first.text : '';
  const next = await send({
    ...draft,
    system:
      draft.system +
      (prefix
        ? '\nПродолжи оборванную реплику с места обрыва. В конце входа передан фрагмент ответа. Сохрани исходный формат.'
        : '\nПредыдущая попытка исчерпала выход без текста. Сразу выдай короткую реплику в заданном формате.'),
    messages: prefix
      ? [
          ...draft.messages,
          { role: 'user', text: JSON.stringify({ endOfAnswer: prefix.slice(-1400) }) },
        ]
      : draft.messages,
  });
  if (!prefix || next?.kind !== 'complete' || !next.text.trim()) return next;
  const text = appendContinuation(prefix, next.text);
  return text.trimEnd() === prefix.trimEnd() ? first : { ...next, text };
}
