import { vi } from 'vitest';
import type { LlmClient } from '../../src/llm/types';
import { fixture as application, answer } from './application-response-fixture';
import { discussesRecapCommand } from '../../src/core/chat-summaries/recap-intent';
import { recapPeriod } from '../../src/core/chat-summaries/recap';
/** Имитация действия для проверок сжатия на известных фразах этого набора.
 * Обращения к основной модели и сжимающей модели учитываем раздельно. */
export async function fixture(options: Parameters<typeof application>[0] = {}) {
  const complete = vi.fn<LlmClient['complete']>(async () => answer);
  const choice = vi.fn<LlmClient['complete']>(async (request) => {
    if (request.sessionId?.startsWith('vk-feedback-')) return answer;
    const ordinary = options.modelClients?.client?.complete ?? complete;
    const current = request.messages.at(-1);
    if (current?.role === 'user' && request.tools?.some((t) => t.name === 'chat_recap')) {
      const text = JSON.parse(current.text ?? '{}').current?.text;
      const period =
        typeof text === 'string' &&
        recapPeriod(
          text,
          typeof options.startAt === 'number' ? options.startAt : Date.now(),
          'Europe/Moscow',
        );
      if (
        period &&
        period !== 'clarify' &&
        !discussesRecapCommand(text) &&
        (!options.modelClients || /что (?:было (?:вчера|с 20|20)|обсуждали вчера)/iu.test(text))
      )
        return {
          kind: 'tool_calls',
          text: null,
          calls: [{ id: 'calendar', name: 'chat_recap', arguments: '{}' }],
          usage: answer.usage,
        };
    }
    return ordinary(request);
  });
  const app = await application({
    ...options,
    modelClients: {
      client: { complete: choice },
      auxiliaryClient: options.modelClients?.auxiliaryClient ?? { complete },
    },
  });
  return { ...app, complete, choice };
}
