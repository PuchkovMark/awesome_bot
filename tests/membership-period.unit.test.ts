import { test, expect } from 'vitest';
import { membershipPeriod } from '../src/core/chat-summaries/membership-period';
test('последние сутки, местная полночь и границы до миллисекунды', () => {
  const at = Date.parse('2026-12-14T09:00:00+03:00');
  const midnight = at - 9 * 3600000;
  const period = (p: string) => membershipPeriod(p, at, 'Europe/Moscow');
  expect(period('за сутки')).toEqual({ from: at - 86400000 + 1, through: at });
  expect(period('last_24h')).toEqual(period('за сутки'));
  expect(period('сегодня')).toEqual({ from: midnight, through: at });
  const yesterday = period('2026-12-13');
  expect(yesterday).toEqual({ from: midnight - 86400000, through: midnight - 1 });
  const event = midnight - 1800000;
  expect(period('за сутки')!.from).toBeLessThanOrEqual(event);
  expect(period('сегодня')!.from).toBeGreaterThan(event);
  expect(period('2026-12-15')).toBeUndefined();
  expect(period('31.02.2026')).toBeUndefined();
  expect(period('за 15-е')).toBeUndefined();
  expect(membershipPeriod('today', midnight, 'Europe/Moscow')).toEqual({
    from: midnight,
    through: midnight,
  });
  expect(
    membershipPeriod('yesterday', Date.parse('2026-03-30T09:00:00+02:00'), 'Europe/Berlin'),
  ).toEqual({
    from: Date.parse('2026-03-29T00:00:00+01:00'),
    through: Date.parse('2026-03-30T00:00:00+02:00') - 1,
  });
});
