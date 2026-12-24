import { llmFailure } from './errors';
import { isRecord, nonblank, transportCalls } from './validation';
import type { LlmResult, LlmUsage } from './types';

export const opencodeGoEndpoint = 'https://opencode.ai/inference/go/openai/v1/chat/completions';
export const llmUserAgent = 'awesome_bot/0.0.0';
function usageCount(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}
function reasoningCount(usage: Record<string, unknown>, output: number | null) {
  if (output === null) return;
  const details = usage.completion_tokens_details;
  const tokens = isRecord(usage.opencode) ? usage.opencode.tokens : undefined;
  const standard = isRecord(details) ? details.reasoning_tokens : undefined;
  const billed = isRecord(tokens) ? tokens.reasoning : undefined;
  // Не смешиваем несовместимые итоги двух квитанций.
  if (billed != null && isRecord(tokens) && tokens.output !== undefined && tokens.output !== output)
    return;
  if (standard != null && billed != null && standard !== billed) return;
  const count = usageCount(standard ?? billed);
  if (count !== null && count <= output) return count;
}
export function normalizeResponse(value: unknown, recoverToolLength = false): LlmResult {
  if (!isRecord(value) || !Array.isArray(value.choices) || value.choices.length !== 1)
    return llmFailure('invalid_response');
  const choice: unknown = value.choices[0];
  if (!isRecord(choice) || !isRecord(choice.message) || choice.message.role !== 'assistant')
    return llmFailure('invalid_response');
  const message = choice.message;
  if (
    message.content !== undefined &&
    message.content !== null &&
    typeof message.content !== 'string'
  )
    return llmFailure('invalid_response');
  if (
    message.refusal !== undefined &&
    message.refusal !== null &&
    typeof message.refusal !== 'string'
  )
    return llmFailure('invalid_response');
  const reported = isRecord(value.usage) ? value.usage : {};
  const input = usageCount(reported.prompt_tokens);
  const details = reported.prompt_tokens_details;
  const cached = usageCount(isRecord(details) ? details.cached_tokens : undefined);
  const output = usageCount(reported.completion_tokens);
  const reasoningTokens = reasoningCount(reported, output);
  const usage: LlmUsage = Object.freeze({
    input,
    ...(input !== null && cached !== null && cached <= input && { cachedInputTokens: cached }),
    output,
    ...(reasoningTokens !== undefined && { reasoningTokens }),
  });
  const finish = choice.finish_reason;
  if (!['stop', 'length', 'content_filter', 'tool_calls'].includes(finish as string))
    return llmFailure('unsupported_response');
  const hasCalls = message.tool_calls !== undefined && message.tool_calls !== null;
  if (hasCalls) {
    if (finish === 'length') {
      // У незавершённого действия нет проверяемых аргументов. Основной цикл
      // получает только причину остановки и квитанцию, без текста и вызовов.
      if (recoverToolLength && Array.isArray(message.tool_calls) && !nonblank(message.refusal))
        return Object.freeze({ kind: 'empty', finishReason: 'length', usage });
      return llmFailure('unsupported_response');
    }
    if (finish !== 'tool_calls' || nonblank(message.refusal)) return llmFailure('invalid_response');
    if (!Array.isArray(message.tool_calls)) return llmFailure('invalid_response');
    try {
      const data = message.tool_calls.map((call: unknown) => {
        if (!isRecord(call) || call.type !== 'function' || !isRecord(call.function)) throw Error();
        return { id: call.id, name: call.function.name, arguments: call.function.arguments };
      });
      const calls = Object.freeze(transportCalls(data).map((call) => Object.freeze(call)));
      return Object.freeze({
        kind: 'tool_calls',
        calls,
        text: typeof message.content === 'string' ? message.content : null,
        usage,
      });
    } catch {
      return llmFailure('invalid_response');
    }
  }
  if (finish === 'tool_calls') return llmFailure('invalid_response');
  if (finish === 'content_filter' || nonblank(message.refusal))
    return Object.freeze({ kind: 'refused', usage });
  if (!nonblank(message.content))
    return Object.freeze({
      kind: 'empty',
      finishReason: finish === 'length' ? ('length' as const) : ('stop' as const),
      usage,
    });
  return Object.freeze({
    kind: finish === 'length' ? 'incomplete' : 'complete',
    text: message.content,
    usage,
  });
}
