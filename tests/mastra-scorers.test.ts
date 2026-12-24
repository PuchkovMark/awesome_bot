import { test, expect, vi } from 'vitest';
import { answerChecks } from '../src/contracts/answer-score';
import { scoreAnswer, measureReply } from '../src/app/mastra/scorers';
import { safeEvent } from '../src/logger/sanitize';
import type { TracePayload } from '../src/storage/trace-types';

test.each(answerChecks)(
  'локальная проверка отличает ошибку %s от остальных этапов',
  async (check) => {
    const signals = Object.fromEntries(answerChecks.map((k) => [k, k !== check]));
    const scores = await scoreAnswer(signals);
    expect(scores[check]).toBe(0);
    for (const other of answerChecks.filter((c) => c !== check)) expect(scores[other]).toBe(1);
  },
);
test('ошибка оценщика не порождает повторов и не приписывает ответу нулевую оценку', async () => {
  const failed = vi.fn(async () => {
    throw Error('закрытые сведения');
  });
  expect(await scoreAnswer({ answer: true }, failed)).toEqual({ answer: null });
  expect(failed).toHaveBeenCalledOnce();
});
test('оценка завершённого ответа не раскрывает содержание и пропускает неприменимые проверки', async () => {
  const traceId = 'a'.repeat(32);
  const logged = vi.fn();
  const trace = {
    diagnostics: { attempts: [{ trace: { role: 'answer', traceId, effort: 'max' } }] },
    tools: [{ name: 'history_search', outcome: 'success', text: 'Скрытая реплика' }],
    publication: { reaction: 'answer', status: 'unknown' },
    resultKind: 'complete',
  } as unknown as TracePayload;
  await measureReply(trace, { event: logged });
  const events = logged.mock.calls.map(([event]) =>
    safeEvent({ ...event, text: 'Скрытая реплика' }),
  );
  expect(events).toMatchObject([
    { check: 'retrieval', score: 1 },
    { check: 'answer', score: 1 },
    { check: 'delivery', score: 0 },
  ]);
  expect(JSON.stringify(events)).not.toContain('Скрытая');
  expect(
    safeEvent({ event: 'answer_score', traceId, version: 1, check: 'Скрытая реплика', score: 1 }),
  ).toBeUndefined();
});
