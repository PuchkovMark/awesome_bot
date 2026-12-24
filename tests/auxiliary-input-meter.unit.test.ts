import { test, expect } from 'vitest';
import { serviceWindow } from '../src/app/auxiliary-input-meter';
import { deepSeekModel } from '../src/llm/deepseek-input';
import { prepareRequest } from '../src/llm/validation';
import type { LlmRequest } from '../src/llm/types';

const plain: LlmRequest = {
  system: 'Границы',
  sessionId: 'test',
  messages: [{ role: 'user', text: 'Кириллица, «слово» 🏳️' }],
  maxOutputTokens: 8192,
};
const schemas = {
  ...plain,
  tools: [{ name: 'lookup', description: 'Выбор', parameters: { type: 'object' as const } }],
};
const results: LlmRequest = {
  ...schemas,
  messages: [
    ...plain.messages,
    { role: 'assistant', toolCalls: [{ id: 'a', name: 'lookup', arguments: '{"value":1}' }] },
    { role: 'tool', callId: 'a', text: '{"строка":"кавычки"}' },
  ],
};
test.each([plain, schemas, results])(
  'профиль low учитывает конверт, схемы и ответы инструментов',
  (r) => {
    const meter = serviceWindow(24_000);
    const body = prepareRequest(r, deepSeekModel, 'low').body;
    expect(meter).toMatchObject({
      window: 24000,
      maxInput: 23999,
      maxOutput: 12000,
      model: deepSeekModel,
    });
    expect(meter.measure(r)).toEqual({
      input: Buffer.byteLength(body) + 512 + r.messages.length * 32,
      method: 'bytes',
      reason: 'uncalibrated',
    });
  },
);
test('приложение не расширяет окно и выход поставщика', () => {
  expect(serviceWindow(2000000)).toMatchObject({ window: 1000000, maxOutput: 384000 });
});
