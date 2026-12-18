import { test, expect, vi } from 'vitest';
import { createLlmClient } from '../src/llm/client';
import { completion, llmConfig } from './helpers/llm-http';
import { loadHy4Counter, hy4Format, hy4Model, hy4Window } from '../src/llm/hy4-input';
import { prepareRequest } from '../src/llm/validation';
import { fitModelWindow } from '../src/core/context/model-window';
import { auxiliaryInputMeter, hy4RecapWindow } from '../src/app/auxiliary-input-meter';
import type { LlmRequest } from '../src/llm/types';
import { loadApplicationConfig } from '../src/config/application';

const plain: LlmRequest = {
  system: 'Система.',
  sessionId: 'local',
  maxOutputTokens: 65536,
  messages: [{ role: 'user', text: 'Привет! Сегодня встреча. '.repeat(100) }],
};
const schema: LlmRequest = {
  ...plain,
  tools: [
    {
      name: 'read_document',
      description: 'Прочитать документ.',
      parameters: {
        type: 'object',
        properties: { start: { type: 'integer' } },
        required: ['start'],
      },
    },
  ],
};
const results: LlmRequest = {
  ...schema,
  messages: [
    ...plain.messages,
    {
      role: 'assistant',
      toolCalls: [{ id: 'a', name: 'read_document', arguments: '{"start":0}' }],
    },
    { role: 'tool', callId: 'a', text: 'Начало в 16:00.' },
  ],
};
const body = (r: LlmRequest) => prepareRequest(r, hy4Model).body;

test('три эталона Jinja2 с add_generation_prompt и фактическая упаковка Hy4', async () => {
  const count = await loadHy4Counter();
  expect(count).toBeDefined();
  expect([plain, schema, results].map((r) => count!(body(r)))).toEqual([726, 887, 921]);
  const recap = { ...plain, reasoningEffort: (await hy4RecapWindow()).reasoningEffort };
  expect(JSON.parse(body(recap))).toHaveProperty('reasoning_effort', 'none');
  expect(count!(body(recap))).toBe(729);
  expect(JSON.parse(body(plain))).not.toHaveProperty('reasoning_effort');
  expect(() => prepareRequest(recap, 'other')).toThrow();
  expect(() => prepareRequest(recap, hy4Model, true)).toThrow();
  expect(
    count!(
      body({
        ...results,
        tools: [...schema.tools!, { ...schema.tools![0]!, name: 'read_history' }],
      }),
    ),
  ).toBeGreaterThan(921);
  const long = 'Заседание 31 декабря в 13:30.\n'.repeat(12000);
  const length = (value: string) =>
    count!(body({ ...plain, messages: [{ role: 'user', text: value }] }));
  expect(length(long)).toBeGreaterThan(128000);
  expect(length(long + 'Поздняя поправка на 16:00!')).toBeGreaterThan(length(long));
  expect(() => count!(prepareRequest(plain, 'other').body)).toThrow();
  expect(() => count!(body({ ...results, messages: results.messages.slice(0, 2) }))).toThrow();
  expect(await loadHy4Counter(new URL('./', import.meta.url))).toBeUndefined();
}, 25000);

test('порог запуска фона измеряется токенизатором, допуск до калибровки остаётся консервативным', async () => {
  const profile = await hy4RecapWindow();
  expect(profile.estimate(plain)).toBe(726);
  expect(profile.estimate(results)).toBe(921);
  expect(profile.measure(results).method).toBe('bytes');
  expect(profile.estimate({ ...results, messages: results.messages.slice(0, 2) })).toBeUndefined();
}, 15000);

test('клиент Hy4 отклоняет генерацию сверх 65 536 до отправки', async () => {
  const fetch = vi.fn(async () => Response.json(completion()));
  const client = createLlmClient({ ...llmConfig, model: hy4Model }, { fetch });
  expect(await client.complete({ ...plain, maxOutputTokens: 65_537 })).toMatchObject({
    code: 'invalid_request',
  });
  expect(fetch).not.toHaveBeenCalled();
  expect(await client.complete(plain)).toMatchObject({ kind: 'complete' });
  expect(fetch).toHaveBeenCalledTimes(1);
});

test('малый выход не расширяет вход, учитываются независимые квоты', () => {
  const fit = (input: number, requestedOutput: number, remaining = hy4Window.window as number) =>
    fitModelWindow({ ...hy4Window, input, requestedOutput, remaining });
  expect(fit(983040, 65536)).toBe(65536);
  expect(fit(983041, 65535)).toBe(0);
  expect(fit(1, 65537)).toBeLessThan(65537);
  expect(fit(100, 65536, 180)).toBe(80);
  expect(fitModelWindow({ ...hy4Window, maxInput: 1199, input: 1200, requestedOutput: 1 })).toBe(0);
});

test('локальный подсчёт применяется только в сверенном диапазоне своей формы', () => {
  const count = (s: string) => s.length;
  const validation = [plain, schema, results].map((request) => ({
    request,
    input: count(body(request)) + 64,
  }));
  const c = {
    model: hy4Model,
    format: hy4Format,
    window: 1048576,
    maxOutput: 65536,
    count,
    margin: 64,
    validation,
  };
  const checked = auxiliaryInputMeter(hy4Model, c);
  expect(checked).toMatchObject(hy4Window);
  expect(checked.measure(schema)).toEqual({ input: validation[1]!.input, method: 'local' });
  expect(checked.measure({ ...plain, system: plain.system + '!' }).method).toBe('bytes');
  for (const calibration of [
    undefined,
    { ...c, format: 'other' },
    { ...c, count: () => NaN },
    { ...c, validation: validation.slice(1) },
  ]) {
    const meter = auxiliaryInputMeter(hy4Model, calibration);
    expect(meter).toMatchObject(hy4Window);
    expect(meter.measure(plain)).toMatchObject({ method: 'bytes', reason: expect.any(String) });
    expect(meter.measure(results).input).toBeGreaterThan(Buffer.byteLength(body(results)));
  }
  expect(auxiliaryInputMeter(hy4Model, { ...c, window: 16000, maxOutput: 4000 })).toMatchObject({
    window: 16000,
    maxInput: 16000,
    maxOutput: 4000,
  });
});

test('назначения 201 и 205 можно независимо включить и вернуть', () => {
  const load = (recap = '', delegation = '') =>
    loadApplicationConfig({
      env: {
        VK_TOKEN: 'vk',
        VK_GROUP_ID: '44',
        BOT_OWNER_ID: 'vk:3',
        OPENCODE_API_KEY: 'key',
        LLM_MODEL: 'deepseek-v4.1-flash',
        DATABASE_PATH: 'test.sqlite',
        MESSAGE_RETENTION_DAYS: '30',
        LLM_SESSION_SECRET: 'distinct-secret',
        LLM_RECAP_MODEL: recap,
        LLM_DELEGATION_MODEL: delegation,
      },
      readFile: () => '',
    }).config;
  const haiku = 'claude-haiku-5-5';
  for (const r of ['', hy4Model])
    for (const d of ['', hy4Model]) {
      expect(load(r, d)).toMatchObject({
        llm: { model: 'deepseek-v4.1-flash' },
        auxiliaryModel: haiku,
        recapModel: r || haiku,
        delegationModel: d || haiku,
      });
    }
  expect(() => load('unsupported')).toThrow();
  expect(() => load('', 'unsupported')).toThrow();
});
