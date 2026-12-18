import { expect, test } from 'vitest';
import { deepSeekWindow, fitModelWindow } from '../src/core/context/model-window';
import { responseRecovery } from '../src/core/agent-loop/response-recovery';
import { requestMeter } from '../src/contracts/request-meter';
import { mainInputMeter } from '../src/app/main-input-meter';
import { completion, fakeClient, llmConfig, llmRequest } from './helpers/llm-http';

test('вход включает технический запас, общая генерация ограничена отдельно', () => {
  for (const [input, requestedOutput, expected] of [
    [615999, 384000, 384000],
    [616000, 384000, 384000],
    [616001, 384000, 383999],
    [900000, 384000, 100000],
    [500000, 500000, 384000],
    [1000001, 10000, 0],
  ] as const)
    expect(fitModelWindow({ ...deepSeekWindow, input, requestedOutput })).toBe(expected);
  const profile = { window: 32768, maxOutput: 8192, input: 29000, requestedOutput: 50000 };
  expect(fitModelWindow(profile)).toBe(3768);
  expect(fitModelWindow({ ...profile, remaining: 29005 })).toBe(5);
  expect(fitModelWindow({ ...profile, remaining: NaN })).toBe(0);
});

test('резерв обычного запроса, чтения и повторного входа зависит от остатка', () => {
  let remaining = 1000000;
  const recovery = responseRecovery({
    question: '?',
    inputLimit: 995904,
    window: 1000000,
    outputLimit: 384000,
    remaining: () => remaining,
  });
  const first = llmRequest({ [requestMeter]: () => 5000 });
  expect(recovery.reserve(first).maxOutputTokens).toBe(384000);
  const next = {
    ...first,
    messages: [...first.messages, { role: 'tool' as const, callId: 'r', text: 'test' }],
  };
  expect(recovery.reserve(next).maxOutputTokens).toBe(384000);
  for (const input of [616000, 616001, 900000]) {
    expect(recovery.reserve({ ...next, [requestMeter]: () => input }).maxOutputTokens).toBe(
      1000000 - input,
    );
  }
  const unavailable = Object.assign(() => 5000, { available: () => false });
  expect(recovery.reserve({ ...next, [requestMeter]: unavailable }).maxOutputTokens).toBe(
    first.maxOutputTokens,
  );
  remaining = 5001;
  expect(recovery.reserve(next).maxOutputTokens).toBe(1);
  remaining = 5000;
  expect(recovery.reserve(next)).toBe(next);
  remaining = 5500;
  expect(recovery.reserve(next).maxOutputTokens).toBe(500);
});
test('после 1 МиБ продолжает считать токены без разрыва кириллицы или эмодзи', async () => {
  const meter = (await mainInputMeter(llmConfig.model, 1000000))!();
  const unit = 'Пенёк 🌳 считает сумму 123.\n';
  const many = unit.repeat(Math.floor(1048576 / Buffer.byteLength(unit)));
  const text = many + 'а'.repeat(Math.floor((1048576 - Buffer.byteLength(many)) / 2));
  const exact = text.padEnd(text.length + 1048576 - Buffer.byteLength(text), '!');
  const count = (text: string) => meter(llmRequest({ messages: [{ role: 'user', text }] }));
  const before = count(exact),
    after = count(exact + '!');
  expect(before).toBeLessThan(500000);
  expect(Math.abs(after - before)).toBeLessThan(5);
  expect(meter.available?.()).toBe(true);
}, 30000);
test('длинный ответ основного клиента принимается целиком, рассуждения остаются скрыты', async () => {
  const text = 'Результат. '.repeat(80000);
  const { client } = fakeClient(completion(text, 'stop', { reasoning_content: 'скрыто' }), {
    mainConversation: true,
  });
  expect((await client.complete(llmRequest({ maxOutputTokens: 384000 }))).kind).toBe('complete');
});
