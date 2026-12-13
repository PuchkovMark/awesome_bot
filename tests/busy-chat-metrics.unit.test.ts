import { test, expect } from 'vitest';
import { outcome, totals, schedule, profiles } from './helpers/busy-chat';
test('отказы не уменьшают задержку ответов, повтор не улучшает полноту', () => {
  const base = { id: 1, chat: 1, at: 10, admitted: 11 };
  const answer = outcome(
    {
      ...base,
      started: 20,
      model: 28,
      finished: 37,
      search: 2,
      sends: [
        { at: 40, answer: true },
        { at: 41, answer: true },
      ],
    },
    60,
  );
  const notice = outcome({ ...base, id: 2, sends: [{ at: 15, answer: false }] }, 60);
  const silent = outcome({ ...base, id: 3, status: 'queue_full', sends: [] }, 60);
  expect(silent.until).toBe(50);
  expect(notice.until).toBe(5);
  expect(answer).toMatchObject({ modelMs: 7, preparation: 8, delivery: 3, queue: 9 });
  expect(totals([answer, notice, silent])).toMatchObject({
    answers: 1,
    notices: 1,
    silent: 1,
    duplicates: 1,
    durations: { response: { n: 1, medianMs: 30, p95Ms: 30 } },
  });
  expect(totals([silent]).durations.response).toEqual({ n: 0, medianMs: null, p95Ms: null });
});
test('в каждой серии три кандидата и девять обычных реплик', () => {
  for (const p of profiles) {
    const flow = schedule(p);
    expect(flow.filter((r) => r.kind === 'question')).toHaveLength(p === 'flood' ? 6 : 4);
    expect(flow.filter((r) => r.kind === 'background')).toHaveLength(9);
    expect(flow.filter((r) => r.kind === 'candidate')).toHaveLength(3);
  }
});
