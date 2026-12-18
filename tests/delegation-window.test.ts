import { expect, test } from 'vitest';
import { helperMeasurement, type HelperWindow } from '../src/core/agent-loop/delegation-context';
import { estimateRequestInput } from '../src/core/context/budget';
import { calls, call, helperFixture, result, task } from './helpers/delegation-fixture';
import type { LlmRequest } from '../src/llm/types';

const provider = (input: number): HelperWindow => ({
  window: 1_000_000,
  maxOutput: 128_000,
  fallback: { window: 72192, maxOutput: 8192 },
  measure: () => ({ input, method: 'local' }),
});
const request = (maxOutputTokens: number): LlmRequest => ({
  system: 'тест',
  sessionId: 'abc',
  maxOutputTokens,
  messages: [{ role: 'user', text: 'вычисли' }],
});
test.each([
  [64000, 8192],
  [150000, 16384],
  [872000, 128000],
  [900000, 100000],
] as const)('допуск %i + %i с независимым выходом родителя', async (input, output) => {
  const f = helperFixture({ profile: provider(input) });
  const issue = (id: string) =>
    call('delegate', id, { goal: 'проверка', sources: ['current'], tools: [], output });
  const results = await Promise.all(['a', 'b'].map((id) => f.execute(issue(id))));
  expect(results.map((r) => r.status)).toEqual(['complete', 'complete']);
  expect(f.attempt).toHaveBeenCalledTimes(2);
  for (const [req] of f.attempt.mock.calls) {
    expect(req.maxOutputTokens).toBe(output);
    expect(estimateRequestInput(req)).toBe(input);
  }
  expect(helperMeasurement(request(output), provider(input), input + output - 1).fits).toBe(false);
  expect(
    helperMeasurement(request(output), { ...provider(input), window: input + output - 1 }).fits,
  ).toBe(false);
});
test.each([
  [872001, 128000],
  [900000, 100001],
  [64000, 128001],
] as const)('недопустимая пара %i + %i не уходит', async (input, output) => {
  const f = helperFixture({ profile: provider(input) });
  expect(
    (await f.execute(call('delegate', 'x', { goal: 'проверка', sources: [], tools: [], output })))
      .status,
  ).toBe('limit');
  expect(f.attempt).not.toHaveBeenCalled();
});
test('три схемы, 700 букв, чтение и серверный повтор занимают два логических шага', async () => {
  const f = helperFixture();
  f.tool.mockResolvedValue({ ref: 'read:r', text: 'Цена 10 рублей', messageIds: [12] });
  f.attempt
    .mockResolvedValueOnce(calls(call('read_document', 'r', {})))
    .mockResolvedValueOnce({ kind: 'error', code: 'server', message: 'test' })
    .mockResolvedValueOnce(result('Цена 10', ['read:r']));
  const tools = ['history_read', 'history_search', 'read_document'];
  expect((await f.execute(task('first', tools))).status).toBe('complete');
  const start = f.attempt.mock.calls[0]![0],
    next = f.attempt.mock.calls[1]![0],
    retried = f.attempt.mock.calls[2]![0];
  expect(start.tools).toHaveLength(3);
  expect(start.messages[0]!.text).toContain('ж'.repeat(700));
  expect(estimateRequestInput(next)).toBeGreaterThan(estimateRequestInput(start));
  expect(next).toBe(retried);
  expect(f.tool).toHaveBeenCalledOnce();
});
