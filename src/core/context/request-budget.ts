import type { LlmRequest } from '../../llm/types';
import { estimateRequestInput } from './budget';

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
      input: estimateRequestInput(request),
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
