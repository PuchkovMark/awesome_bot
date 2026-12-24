import { expect, test } from 'vitest';
import { join } from 'node:path';
import { delegationCases, comparisonBudget } from '../src/evals/delegation';
import { runDelegationScenarios } from '../src/evals/runner';
import { delegationReport, writeLocalJson } from '../src/evals/report';
import { compareCase } from './helpers/delegation-comparison';

test.each(delegationCases.map((s) => s.id))(
  'доступность прямых инструментов и учёт всех попыток — %s',
  async (id) => {
    const samples = await runDelegationScenarios(compareCase, [id]);
    const report = delegationReport(samples, 'local');
    if (process.env.DELEGATION_LOCAL_RESULTS)
      await writeLocalJson(join(process.env.DELEGATION_LOCAL_RESULTS, id + '.json'), report);
    expect(report.eligibleForReview).toBe(false);
    expect(report.rows).toHaveLength(1);
    for (const row of report.rows) {
      expect(row, row.mode).toMatchObject({
        passed: true,
        delivered: 1,
        missing: [],
        missingReads: [],
        unknown: 0,
        compactions: 0,
      });
      for (const call of row.attempts.filter((a) => a.role === 'helper'))
        expect(call.maxOutput).toBe(50_000 / 5);
      expect(row.checked).toBe(row.required);
      expect(row.mainInput).toBeGreaterThan(0);
      expect(row.allTokens).toBeGreaterThan(row.mainInput!);
      if (['greeting', 'current', 'lookup', 'denied'].includes(id))
        expect(row.helperAttempts).toBe(0);
      if (id === 'conflict') expect(row).toMatchObject({ search: 1, pages: 1, documents: 1 });
      if (row.mode === 'trial' && ['conflict', 'correction', 'rounding'].includes(id)) {
        expect(row.branches).toBe(id === 'conflict' ? 2 : 1);
        expect(row.helperAttempts).toBeGreaterThan(0);
        expect(row.contributed.length).toBeGreaterThan(0);
      }
    }
    expect(JSON.stringify(report)).not.toMatch(/Пенёк|Маяк|барбарис|synthetic-go|поправке/iu);
  },
  45000,
);
test('потеря квитанции и любой исчерпанный предел останавливают опыт', () => {
  const cap = { calls: 2, input: 100, output: 20, micros: 120, microsPerMillion: 1000000 };
  for (const limit of [{ calls: 1 }, { input: 99 }, { output: 19 }, { micros: 119 }]) {
    const b = comparisonBudget({ ...cap, ...limit });
    b.reserve(50, 10)({ input: 50, output: 10 });
    expect(() => b.reserve(50, 10)).toThrow();
    expect(b.totals().calls).toBe(1);
  }
  const b = comparisonBudget(cap);
  b.reserve(50, 10)(undefined);
  expect(() => b.reserve(1, 1)).toThrow();
  expect(b.totals()).toMatchObject({ input: 50, output: 10, stopped: true });
});
