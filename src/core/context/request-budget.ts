import { requestMeter } from '../../contracts/request-meter';
import type { LlmRequest } from '../../llm/types';
import { byteRequestInput, estimateRequestInput } from './budget';

export type InputClass = 'plain' | 'schemas' | 'results';
export type InputCounter = (request: LlmRequest) => {
  format: InputClass;
  text: number;
  media: number;
};
export type CounterFactory = () => InputCounter;
export type InputMargins = Partial<Record<InputClass, number>>;

export function requestBudget(counter?: InputCounter, margins: InputMargins = {}) {
  return (request: LlmRequest) => {
    const fallback = (reason: 'unavailable' | 'unsupported' | 'uncalibrated') => ({
      mode: 'bytes' as const,
      reason,
      input: byteRequestInput(request),
      margin: 0,
    });
    if (!counter) return fallback('unavailable');
    try {
      const { format, text, media } = counter(request);
      const margin = margins[format];
      if (margin === undefined || media) return fallback('uncalibrated');
      if (!Number.isSafeInteger(text) || text <= 0 || !Number.isSafeInteger(margin) || margin < 0)
        return fallback('unsupported');
      return { mode: 'local' as const, format, input: text + margin, margin };
    } catch {
      return fallback('unsupported');
    }
  };
}

export function fitsRequestWindow(request: LlmRequest, window: number) {
  return (
    (request[requestMeter]?.(request) ?? byteRequestInput(request)) + request.maxOutputTokens <=
    window
  );
}

// Стоимость проверяем после подстановки целой партии. До получения следующих
// результатов им оставляем такую же долю, как текущему. Размер сообщения tool
// отдельно ограничен транспортным конвертом.
export function fitsPendingResult(
  request: LlmRequest,
  pending: readonly string[],
  text: string,
  limit: number,
) {
  if (!pending.length || pending.length * Buffer.byteLength(text) > 1048576) return false;
  const candidate = {
    ...request,
    messages: [
      ...request.messages,
      ...pending.map((callId) => ({ role: 'tool' as const, callId, text })),
    ],
  };
  return estimateRequestInput(candidate) <= limit;
}
