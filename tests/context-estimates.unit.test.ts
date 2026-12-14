import { test, expect } from 'vitest';
import { contextEstimates, type Measurement } from '../src/evals/context-estimates';

function report(rows: Measurement[]) {
  return contextEstimates(rows, 'main', 'v1')[0]!;
}
function series(): Measurement[] {
  return [2, -33, 0, 1, 35, -48].map((delta, i) => ({
    format: 'plain',
    model: 'main',
    version: 'v1',
    split: i < 4 ? 'tune' : 'control',
    actual: 500,
    local: 500 + delta,
    old: 1700,
    localMs: i,
  }));
}
test('отдельный контроль обеих сторон ошибки и запаса', () => {
  const rows = series();
  expect(report(rows)).toMatchObject({
    enabled: true,
    margin: 320,
    local: { medianAbsolute: 41.5, over: 35, under: 48 },
    reserved: { under: 0, over: 355 },
  });
  rows[4]!.actual = 856;
  expect(report(rows)).toMatchObject({ enabled: false, margin: 320, reserved: { under: 1 } });
});
test('неизвестный или поздний расход, другая модель и версия, ухудшение точности', () => {
  const rows = series();
  rows[1]!.actual = null;
  expect(report(rows)).toMatchObject({ enabled: false, missing: 1 });
  rows[1]!.actual = 500;
  expect(report(rows).enabled).toBe(true);
  for (const change of [
    { model: 'other' },
    { version: 'v2' },
    { format: 'schemas' as const },
    { old: 500, local: 2200 },
  ])
    expect(report(rows.map((s, i) => (i === 4 ? { ...s, ...change } : s))).enabled).toBe(false);
});
