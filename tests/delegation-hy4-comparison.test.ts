import { join } from 'node:path';
import { expect, test } from 'vitest';
import {
  compareDelegationVariants,
  delegationCases,
  delegationVariants,
} from '../src/evals/delegation';
import { delegationReport, writeLocalJson } from '../src/evals/report';
import { compareCase } from './helpers/delegation-comparison';

test.each(delegationCases.map((s) => [s.id, s] as const))(
  '205, прямой ответ и два назначения помощника — %s',
  async (id, scene) => {
    const samples = await compareDelegationVariants(
      (item, variant) =>
        compareCase(item, variant === 'direct' ? 'direct' : 'trial', undefined, variant),
      [scene],
    );
    const report = delegationReport(samples, 'local');
    if (process.env.DELEGATION_HY4_LOCAL_RESULTS)
      await writeLocalJson(join(process.env.DELEGATION_HY4_LOCAL_RESULTS, id + '.json'), report);
    expect(report.rows.map((r) => r.variant)).toEqual(delegationVariants);
    expect(report.eligibleForReview).toBe(false);
    for (const row of report.rows) {
      expect(row, row.variant).toMatchObject({
        passed: true,
        delivered: 1,
        missing: [],
        missingReads: [],
        unknown: 0,
        compactions: 0,
      });
      expect(row.checked).toBe(row.required);
      const expected =
        row.variant === 'direct'
          ? 0
          : id === 'conflict'
            ? 2
            : ['correction', 'rounding'].includes(id)
              ? 1
              : 0;
      expect(row.branches).toBe(expected);
      for (const call of row.attempts.filter((a) => a.role === 'helper'))
        expect(call.maxOutput).toBe(row.variant === 'hy4-flash' ? 65536 : 8192);
    }
    expect(JSON.stringify(report)).not.toMatch(/Пенёк|Маяк|барбарис|synthetic-go|поправке/iu);
  },
  45000,
);
