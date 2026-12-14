import { localDay } from './calendar';
import { parseRecapPeriod } from './recap-period';

/** Снимок заканчивается временем вопроса. Обе границы SQL включительны. */
export function membershipPeriod(value: string, at: number, timezone: string) {
  const input = value.trim().toLowerCase();
  const recent = /^(?:за |последние )?(\d{1,3}) (час(?:а|ов)?|день|дня|дней|суток)$/u.exec(input);
  const hours = ['last_24h', 'сутки', 'за сутки', 'последние сутки'].includes(input)
    ? 24
    : recent
      ? Number(recent[1]) * (recent[2]!.startsWith('час') ? 1 : 24)
      : undefined;
  if (hours !== undefined)
    return hours > 0 ? { from: Math.max(0, at - hours * 3600000 + 1), through: at } : undefined;
  const offset = ['today', 'сегодня'].includes(input)
    ? 0
    : ['yesterday', 'вчера'].includes(input)
      ? -1
      : undefined;
  const period =
    offset === undefined
      ? parseRecapPeriod(input, at, timezone)
      : { kind: 'period' as const, period: localDay(at, timezone, offset) };
  if (period.kind !== 'period') return;
  const { from, to } = period.period;
  const through = Math.min(at, to - 1);
  if (from >= 0 && from <= through) return { from, through };
}
