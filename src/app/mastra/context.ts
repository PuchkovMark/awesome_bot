import type { CoreMessage } from '@mastra/core/llm';
import type { InputProcessor } from '@mastra/core/processors';
import { requestCurrent } from '../../contracts/request-meter';
import { estimateRequestInput } from '../../core/context/budget';
import { deepSeekWindow } from '../../core/context/model-window';
import type { DeepSeekEffort, LlmRequest, LlmResult } from '../../llm/types';
import { serviceInput } from '../auxiliary-input-meter';

// Проверка привязана к одному запуску. Снимок запроса и выданные схемы
// принадлежат харнесу, пользователь не может передать их через текст.
export function stepContext(
  original: LlmRequest,
  effort: DeepSeekEffort,
  limit: number,
  prepare: (request: LlmRequest) => (() => Promise<LlmResult>) | undefined,
) {
  if ('reasoningEffort' in original) throw new TypeError();
  const request: LlmRequest = {
    ...original,
    messages: structuredClone(original.messages),
    ...(original.tools && { tools: structuredClone(original.tools) }),
  };
  const { maxOutputTokens, signal, [requestCurrent]: fresh } = request;
  if (
    !Number.isSafeInteger(limit) ||
    !Number.isSafeInteger(maxOutputTokens) ||
    maxOutputTokens <= 0
  )
    throw new TypeError();
  const issued = request.tools?.map((tool) => tool.name) ?? [];
  let send: ReturnType<typeof prepare>;
  let failure: 'invalid_request' | 'context_length' | 'cancelled' = 'cancelled';
  const current = () => {
    try {
      return !signal?.aborted && (!fresh || fresh());
    } catch {
      return false;
    }
  };
  return {
    messages: conversation(request),
    authorize() {
      if (send || failure !== 'cancelled' || !current()) return;
      failure = 'invalid_request';
      const input = effort === 'low' ? serviceInput(request) : estimateRequestInput(request);
      if (!Number.isSafeInteger(input) || input <= 0) return;
      if (maxOutputTokens > deepSeekWindow.maxOutput || input + maxOutputTokens > limit) {
        failure = 'context_length';
        return;
      }
      send = prepare(request);
      if (!send) return;
      failure = 'cancelled';
      return { activeTools: issued, modelSettings: { maxOutputTokens, maxRetries: 0 } };
    },
    authorizedCall: () => (current() ? send : undefined),
    failure: () => failure,
  };
}

export const contextProcessor: InputProcessor = {
  id: 'penek-context',
  processInputStep({ requestContext, abort }) {
    const authorize = requestContext?.get<'authorize', ReturnType<typeof stepContext>['authorize']>(
      'authorize',
    );
    const step = authorize?.();
    if (!step) return abort('Контекст больше недоступен.');
    return step;
  },
};

function conversation(request: LlmRequest): CoreMessage[] {
  const names = new Map<string, string>();
  const result = request.messages.map((message): CoreMessage => {
    if (names.size && message.role !== 'tool') throw new TypeError();
    if (message.role === 'user') return { role: 'user', content: message.text };
    if (message.role === 'tool') {
      const name = names.get(message.callId);
      if (!name || !names.delete(message.callId)) throw new TypeError();
      return {
        role: 'tool',
        content: [
          { type: 'tool-result', toolCallId: message.callId, toolName: name, result: message.text },
        ],
      };
    }
    const calls = (message.toolCalls ?? []).map((call) => {
      if (names.has(call.id)) throw new TypeError();
      names.set(call.id, call.name);
      return {
        type: 'tool-call' as const,
        toolCallId: call.id,
        toolName: call.name,
        args: call.arguments,
      };
    });
    return {
      role: 'assistant',
      content: [...(message.text ? [{ type: 'text' as const, text: message.text }] : []), ...calls],
    };
  });
  if (names.size) throw new TypeError();
  return result;
}
