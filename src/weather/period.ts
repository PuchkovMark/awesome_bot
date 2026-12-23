export type Period =
  | { view: 'next_week' }
  | {
      view: 'current' | 'hourly' | 'daily';
      day: number;
      hour: number;
      count: number;
    };

function integer(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}

const fields = new Set(['city', 'region', 'view', 'day', 'hour', 'count']);
export function weatherPeriod(args: Record<string, unknown>): Period | undefined {
  if (Object.keys(args).some((k) => !fields.has(k))) return;
  const { view, day = 0, hour = 0, count = 1 } = args;
  if (view === 'next_week')
    return 'day' in args || 'hour' in args || 'count' in args ? undefined : { view };
  if (view !== 'current' && view !== 'hourly' && view !== 'daily') return;
  if (!integer(day, 0, 6) || !integer(hour, 0, 23)) return;
  if (view === 'current' && (day !== 0 || count !== 1)) return;
  if (view !== 'hourly' && args.hour !== undefined) return;
  if (!integer(count, 1, view === 'hourly' ? 24 : 7)) return;
  if (view === 'hourly' ? day * 24 + hour + count > 168 : day + count > 7) return;
  return { view, day, hour, count };
}

// Только календарная арифметика. Первый день уже определён по времени города.
export function nextWeek(firstLocalDay: string) {
  const first = Date.parse(firstLocalDay + 'T00:00Z');
  const offset = 7 - ((new Date(first).getUTCDay() + 6) % 7);
  const date = (day: number) => new Date(first + day * 86400000).toISOString().slice(0, 10);
  return { from: date(offset), through: date(offset + 6), availableThrough: date(6) };
}

// Местный календарь применяется только к выборке рядов. Внутреннее время — UTC.
export function cityTime(utcMs: number, timezone: string) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(utcMs);
  const values = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return (
    values.year + '-' + values.month + '-' + values.day + 'T' + values.hour + ':' + values.minute
  );
}
