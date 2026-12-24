import { llmFailure } from '../llm/errors';
import type { LlmClient } from '../llm/types';

// Решение об ответе получает один текстовый фрагмент беседы без инструментов.
export function createGroupReplyClient(gate: LlmClient): LlmClient {
  return {
    ...(gate.inputMeter && { inputMeter: gate.inputMeter }),
    ...(gate.runSteps && { runSteps: gate.runSteps }),
    ...(gate.confirmsDispatch && { confirmsDispatch: true }),
    async complete(request) {
      const [input] = request.messages;
      if (
        request.messages.length !== 1 ||
        input?.role !== 'user' ||
        input.image ||
        input.images ||
        request.tools?.length
      )
        return llmFailure('invalid_request');
      return gate.complete(request);
    },
  };
}
