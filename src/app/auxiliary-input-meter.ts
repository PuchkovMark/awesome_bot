import { questionImageTokens } from '../contracts/message-image';
import { deepSeekWindow } from '../core/context/model-window';
import { deepSeekModel } from '../llm/deepseek-input';
import { prepareRequest } from '../llm/validation';
import type { LlmRequest } from '../llm/types';
import type { HelperWindow } from '../core/agent-loop/delegation-context';

// Для low нет отдельной калибровки. Учитываем весь конверт, служебную
// разметку и стоимость фото после декодирования вместо длины base64.
export function serviceInput(request: LlmRequest) {
  let media = 0;
  const messages = request.messages.map((message) => {
    if (message.role !== 'user' || !(message.image || message.images)) return message;
    media += questionImageTokens(message);
    return { role: message.role, text: message.text };
  });
  const { body } = prepareRequest({ ...request, messages }, deepSeekModel, 'low');
  return Buffer.byteLength(body) + 512 + messages.length * 32 + media;
}

export function serviceWindow(contextTokens: number) {
  const window = Math.min(contextTokens, deepSeekWindow.window);
  const maxOutput = Math.min(deepSeekWindow.maxOutput, Math.floor(window / 2));
  return {
    model: deepSeekModel,
    window,
    maxInput: window - 1,
    maxOutput,
    fallback: { window, maxOutput },
    measure(request: LlmRequest) {
      return { input: serviceInput(request), method: 'bytes' as const, reason: 'uncalibrated' };
    },
  };
}

export type DelegationSettings = 'direct' | 'baseline' | 'trial';
export type DelegationPolicy =
  | { readonly mode: 'baseline' | 'direct' }
  | { readonly mode: 'trial'; readonly profile: HelperWindow };
