import { parseBirthday, type Birthday } from './sources';

export interface LocalDay extends Birthday {
  readonly year: number;
  readonly minute: number;
}
const dayMs = 86_400_000;
export function localDay(now: number, zone: string): LocalDay {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: zone,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    hourCycle: 'h23',
  }).formatToParts(now);
  const get = (name: string) => Number(parts.find((part) => part.type === name)?.value);
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    minute: get('hour') * 60 + get('minute'),
  };
}
function ordinal(date: Birthday, year: number) {
  const last = new Date(Date.UTC(year, date.month, 0)).getUTCDate();
  return Date.UTC(year, date.month - 1, Math.min(last, date.day)) / dayMs;
}
export function civilDay(date: LocalDay) {
  return ordinal(date, date.year);
}
export function occurrence(date: Birthday, now: LocalDay, from = civilDay(now)) {
  const year = new Date(from * dayMs).getUTCFullYear();
  const target = ordinal(date, year);
  return target < from ? ordinal(date, year + 1) : target;
}
export function civilDate(day: number): Birthday {
  const date = new Date(day * dayMs);
  return { month: date.getUTCMonth() + 1, day: date.getUTCDate() };
}
export function period(now: LocalDay, raw: string) {
  const text = raw.toLowerCase().trim();
  const today = civilDay(now);
  const days = /^(?:за |на |в )?(?:ближайшие |следующие )?(\d{1,3}) (?:дня|дней|день)$/u.exec(text);
  if (days && Number(days[1]) > 0 && Number(days[1]) <= 365)
    return { from: today, to: today + Number(days[1]) - 1 };
  if (/^(?:на |в )?(?:эту |этой )?недел[юе]$/u.test(text))
    return { from: today, to: today + 6 - ((today + 3) % 7) };
  if (/^(?:в )?(?:этом |этот )?месяц[е]?$/u.test(text))
    return { from: today, to: Date.UTC(now.year, now.month, 0) / dayMs };
  const dates = /^(?:с (.+?) )?(?:по|до) (.+)$/u.exec(text);
  if (!dates) return;
  const first = dates[1] ? parseBirthday(dates[1]) : now;
  const last = parseBirthday(dates[2]!);
  if (!first || !last) return;
  const from = occurrence(first, now);
  const to = occurrence(last, now, from);
  return to >= from && to - from < 366 ? { from, to } : undefined;
}
export function upcoming<T extends { date: Birthday }>(
  entries: readonly T[],
  now: LocalDay,
  window?: { from: number; to?: number },
) {
  const from = window?.from ?? civilDay(now);
  const sorted = entries
    .map((person) => ({ ...person, when: occurrence(person.date, now, from) }))
    .filter((row) => window?.to === undefined || row.when <= window.to)
    .sort((a, b) => a.when - b.when);
  return window?.to === undefined ? sorted.filter((row) => row.when === sorted[0]?.when) : sorted;
}
