import type { ModelAttemptMeter, ModelStep } from '../contracts/chat-metrics';
import { requestCurrent, requestDispatch } from '../contracts/request-meter';
import type { LlmClient, LlmRequest, LlmResult } from '../llm/types';

/** Бронь уже получена. До фактической отправки её можно снять без списания. */
export async function measureModelCall(
  meter: ModelAttemptMeter | undefined,
  client: LlmClient,
  request: LlmRequest,
  step?: ModelStep,
  options: {
    current?: () => boolean;
    onSend?: () => void | (() => void);
    invoke?: LlmClient['complete'];
  } = {},
): Promise<LlmResult> {
  let sent = false;
  const confirm = () => {
    if (sent) throw new Error('Повтор отправки.');
    // Сначала подтверждаем владение работой. При отказе учёта
    // снимаем отметку ожидания квитанции, сеть ещё не вызвана.
    const undo = options.onSend?.();
    try {
      meter?.sent?.(step);
      sent = true;
    } catch (error) {
      undo?.();
      throw error;
    }
  };
  let result: LlmResult;
  try {
    const invoke = options.invoke ?? client.complete.bind(client);
    if (client.confirmsDispatch) {
      result = await invoke({
        ...request,
        ...(options.current && { [requestCurrent]: options.current }),
        [requestDispatch]: confirm,
      });
    } else {
      if (options.current && !options.current())
        return { kind: 'error', code: 'cancelled', message: 'Обращение к модели отменено.' };
      confirm();
      result = await invoke(request);
    }
  } catch (error) {
    if (sent) meter?.failed?.();
    throw error;
  } finally {
    if (!sent) meter?.cancelBeforeSend();
  }
  if (sent && result?.kind === 'tool_calls') meter?.offeredCalls?.(result.calls);
  if (sent && result?.kind === 'error' && result.code !== 'cancelled') meter?.failed?.();
  return result;
}
