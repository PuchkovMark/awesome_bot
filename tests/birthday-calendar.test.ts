import { expect, test } from 'vitest';
import { localDay, civilDate, civilDay, period, upcoming } from '../src/core/birthdays/calendar';
test('местная дата, все совпадения и переход к январю', () => {
  const now = Date.parse('2026-12-29T23:00Z');
  const day = localDay(now, 'Europe/Moscow');
  expect(day).toEqual({ day: 30, month: 12, year: 2026, minute: 120 });
  expect(localDay(now, 'UTC').day).toBe(29);
  const list = [1, 30, 31, 31].map((day) => ({ date: { day, month: day === 1 ? 1 : 12 } }));
  expect(upcoming(list, day)).toHaveLength(1);
  expect(upcoming(list, day, { from: civilDay(day) + 1 })).toHaveLength(2);
  expect(
    upcoming(list, day, period(day, 'с 30 декабря по 1 января')).map((row) => row.date.day),
  ).toEqual([30, 31, 31, 1]);
  expect(period(day, 'на 7 дней')?.to).toBe(civilDay(day) + 6);
});
test('в будущем январском интервале нет именинников до его начала', () => {
  const now = { day: 30, month: 12, minute: 1, year: 2026 };
  const dates = [2, 5, 10, 11].map((day) => ({ date: { day, month: 1 } }));
  const range = period(now, 'с 5 января по 10 января');
  expect(upcoming(dates, now, range).map((row) => row.date.day)).toEqual([5, 10]);
  const nextYear = period(now, 'с 10 января по 2 января');
  expect(upcoming(dates, now, nextYear).map((row) => row.date.day)).toEqual([10, 11, 2]);
});
test('29 февраля учитывается 28-го только в невисокосный год', () => {
  const list = [28, 29].map((day) => ({ date: { day, month: 2 } }));
  const now = { day: 28, month: 2, minute: 0, year: 2027 };
  expect(upcoming(list, now).map((row) => civilDate(row.when).day)).toEqual([28, 28]);
  expect(upcoming(list, { ...now, year: 2028 })).toHaveLength(1);
  expect(upcoming(list, { ...now, year: 2028, day: 29 })[0]?.date.day).toBe(29);
});
