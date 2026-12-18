import { expect, test } from 'vitest';
import { longTaskChecks } from '../src/evals/long-tasks';
test('локальная оценка включает границу окна, выборку и четыре версии плана', () => {
  const checks = longTaskChecks();
  expect(checks.map((c) => c.outcome)).toEqual(['passed', 'passed']);
  expect(JSON.stringify(checks)).not.toContain('Цена 300');
});
