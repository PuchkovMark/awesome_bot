import { test, expect } from 'vitest';
import {
  auxiliaryFormat,
  auxiliaryInputMeter,
  type AuxiliaryCalibration,
} from '../src/app/auxiliary-input-meter';
import { prepareRequest } from '../src/llm/validation';
import type { LlmRequest } from '../src/llm/types';
import { haiku } from './helpers/delegation-fixture';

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
test('в измерение включён весь фактический формат, расширение требует независимой проверки всех форм', () => {
  const count = (body: string) => Array.from(body).length;
  const body = (r: LlmRequest) => prepareRequest(r, haiku).body;
  const margin = 64;
  const validation = [plain, schemas, results].map((request) => ({
    request,
    input: count(body(request)) + margin,
  }));
  const c: AuxiliaryCalibration = {
    model: haiku,
    format: auxiliaryFormat,
    window: 1_000_000,
    maxOutput: 128000,
    count,
    validation,
    margin,
  };
  const checked = auxiliaryInputMeter(haiku, c);
  for (const { request, input } of validation)
    expect(checked.measure(request)).toEqual({ input, method: 'local' });
  expect(checked.measure({ ...plain, system: 'а'.repeat(2048) }).method).toBe('bytes');
  for (const calibration of [
    { ...c, model: 'deepseek' },
    { ...c, format: 'unknown' },
    { ...c, margin: 63 },
    { ...c, validation: validation.slice(1) },
    { ...c, count: () => NaN },
    undefined,
  ]) {
    const meter = auxiliaryInputMeter(haiku, calibration);
    expect(meter.window).toBe(72192);
    expect(meter.measure(results)).toEqual({
      method: 'bytes',
      input: Buffer.byteLength(body(results)) + 256,
    });
  }
});
