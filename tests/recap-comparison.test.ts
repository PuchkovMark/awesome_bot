import { expect, test } from 'vitest';
import { openStorage } from '../src/storage/index';
import { lifecycleBackend } from '../src/storage/lifecycle-store';
import { chatSummaryStore } from '../src/storage/chat-summary-store';
import { scopeFor } from './helpers/connection-scope';
import { denseRecapDate, denseRecapFacts, seedDenseRecapDay } from './helpers/dense-recap-day';
import { recapReport, summaryFactChecks, type RecapSample } from '../src/evals/chat-summaries';
import { localDay } from '../src/core/chat-summaries/calendar';
import { recap } from '../src/core/chat-summaries/recap';
import { summaryEngine } from '../src/core/chat-summaries/worker';
import { auxiliaryInputMeter } from '../src/app/auxiliary-input-meter';

test('Плотный день 1 430, три контрольных факта и итог недели без повторного обращения', async () => {
  const db = await openStorage(':memory:');
  try {
    const scope = scopeFor(db, 'vk:201');
    lifecycleBackend(db).transaction(scope, (d) => seedDenseRecapDay(d, scope.chatId));
    const store = chatSummaryStore(db, 'recap');
    const engine = summaryEngine(store, 250);
    const day = localDay(denseRecapDate, 'Europe/Moscow', -1);
    const week = { ...day, from: localDay(day.from, day.timezone, -6).from };
    const calls: string[] = [];
    const run = {
      scope,
      current: () => true,
      cutoff: store.bounds(scope).cutoff!,
      adaptive: { ...auxiliaryInputMeter('hy4-flash'), remaining: () => 1_500_000 },
      compression: {
        inputLimit: 983040,
        outputLimit: 65536,
        sessionId: 'x'.repeat(64),
        signal: new AbortController().signal,
        async invoke(request: import('../src/llm/types').LlmRequest) {
          const data = JSON.parse(request.messages[0]!.text!);
          expect(data.rows).toHaveLength(1430);
          for (const marker of denseRecapFacts) expect(request.messages[0]!.text).toContain(marker);
          expect(data.rows[714][2]).toBe('Ира');
          calls.push(request.system);
          return {
            kind: 'complete' as const,
            text: JSON.stringify({
              text: 'Выбрали зал Б. Ира принесёт ключ. Встреча перенесена на 28 ноября.',
              facts: [
                ['Зал Б', 1],
                ['Ира принесёт ключ', 715],
                ['Исправление на 28 ноября', 1430],
              ],
            }),
            usage: { input: 100, output: 6 },
          };
        },
      },
    };
    const daily = await recap(engine, store, run, day);
    expect(summaryFactChecks(daily.text).every((check) => check.matches)).toBe(true);
    const weekly = await recap(engine, store, run, week);
    expect(weekly.text).toBe(daily.text);
    expect(weekly.ids).toEqual(daily.ids);
    expect(calls).toHaveLength(1);
  } finally {
    await db.close();
  }
});
test('Отчёт различает тарифные ступени на вызов, оценку на подменах и пропуски', () => {
  const source: RecapSample = {
    mode: 'haiku',
    period: 'day',
    sourceCount: 1000,
    sourceBytes: 250_000,
    resultBytes: 1500,
    complete: true,
    missingFacts: [],
    elapsedMs: 30,
    attempts: [
      { input: 75_000, output: 1000 },
      { input: 75_000, output: 1000 },
    ],
  };
  const cases: RecapSample[] = [
    source,
    { ...source, elapsedMs: 10, attempts: [{ input: 150000, output: 2000 }] },
    { ...source, mode: 'haiku-minimal', attempts: [{ input: 10, output: null }] },
    { ...source, mode: 'hy4-flash' },
    { ...source, period: 'week', resultBytes: 0, complete: false },
    { ...source, period: 'fragment', missingFacts: ['corrected-date'] },
  ];
  const { rows, latency } = recapReport(cases, 'provider');
  expect(rows[0]?.usdPerThousand).toBeCloseTo(0.016, 6);
  expect(rows[1]?.usdPerThousand).toBeCloseTo(0.08, 6);
  expect(rows[2]).toMatchObject({ unknown: 1, usdPerThousand: null });
  expect(rows[3]?.usdPerThousand).toBeCloseTo(0.011062, 6);
  expect(rows.slice(-2).every((row) => row.ratio === null && row.usdPerThousand === null)).toBe(
    true,
  );
  expect(latency[0]).toEqual({ group: 'haiku/day', n: 2, medianMs: 20, p95Ms: 30 });
  expect(recapReport(cases, 'fixture').rows.every((row) => row.usdPerThousand === null)).toBe(true);
});
