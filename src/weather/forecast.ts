import { cityTime, nextWeek, type Period } from './period';
import type { City } from './location';

const conditions = new Map<number, string>([
  [0, 'ясно'],
  [1, 'в основном ясно'],
  [2, 'переменная облачность'],
  [3, 'пасмурно'],
  [45, 'туман'],
  [48, 'изморозь и туман'],
  [51, 'слабая морось'],
  [53, 'морось'],
  [55, 'сильная морось'],
  [56, 'переохлаждённая морось'],
  [57, 'сильная переохлаждённая морось'],
  [61, 'небольшой дождь'],
  [63, 'дождь'],
  [65, 'сильный дождь'],
  [66, 'ледяной дождь'],
  [67, 'сильный ледяной дождь'],
  [71, 'небольшой снег'],
  [73, 'снег'],
  [75, 'сильный снег'],
  [77, 'снежные зёрна'],
  [80, 'небольшой ливень'],
  [81, 'ливень'],
  [82, 'сильный ливень'],
  [85, 'снежные заряды'],
  [86, 'сильные снежные заряды'],
  [95, 'гроза'],
  [96, 'гроза с градом'],
  [99, 'гроза с сильным градом'],
]);

const common = {
  temperature_2m: '°C',
  apparent_temperature: '°C',
  wind_speed_10m: 'm/s',
  precipitation: 'mm',
  weather_code: 'wmo code',
};
export const forecastFields = {
  current: common,
  hourly: { ...common, precipitation_probability: '%' },
  daily: {
    weather_code: 'wmo code',
    temperature_2m_min: '°C',
    temperature_2m_max: '°C',
    precipitation_probability_max: '%',
  },
} as const;
type Row = Record<string, unknown>;
function record(v: unknown): Row {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new TypeError();
  return v as Row;
}

function values(fields: Record<string, string>, units: Row, group: Row, index?: number) {
  const row: Record<string, number | string | null> = {};
  for (const [field, unit] of Object.entries(fields)) {
    if (units[field] !== unit) throw new TypeError();
    const data = group[field];
    const value = index === undefined ? data : Array.isArray(data) ? data[index] : null;
    if (unit === 'wmo code') {
      row.condition = typeof value === 'number' ? (conditions.get(value) ?? null) : null;
      continue;
    }
    const max = unit === 'mm' ? 1000 : unit === 'm/s' ? 150 : 100;
    row[field] =
      typeof value === 'number' && value >= (unit === '°C' ? -120 : 0) && value <= max
        ? value
        : null;
  }
  if (
    typeof row.temperature_2m_min === 'number' &&
    typeof row.temperature_2m_max === 'number' &&
    row.temperature_2m_min > row.temperature_2m_max
  )
    throw new TypeError();
  return row;
}

function series(data: Row, view: 'daily' | 'hourly', dayStart: number) {
  const group = record(data[view]);
  const units = record(data[view + '_units']);
  const times = group.time;
  const daily = view === 'daily';
  const step = daily ? 86400000 : 3600000;
  const fields = forecastFields[view];
  if (!Array.isArray(times) || times.length !== (daily ? 7 : 168) || units.time !== 'iso8601')
    throw new TypeError();
  for (const field of Object.keys(fields)) {
    if (!Array.isArray(group[field]) || group[field].length !== times.length) throw new TypeError();
  }
  return times.map((time, i) => {
    const expected = new Date(dayStart + i * step).toISOString().slice(0, daily ? 10 : 16);
    if (time !== expected) throw new TypeError();
    return { time: expected, ...values(fields, units, group, i) };
  });
}

// Сравниваем местные календарные метки, не подставляя часовой пояс сервера.
export function parseForecast(raw: unknown, now: number) {
  try {
    const data = record(raw);
    const timezone = data.timezone;
    if (typeof timezone !== 'string' || !Intl.supportedValuesOf('timeZone').includes(timezone))
      return;
    const local = cityTime(now, timezone);
    const day = local.slice(0, 10);
    const dayStart = Date.parse(day + 'T00:00Z');
    const current = record(data.current);
    const units = record(data.current_units);
    const time =
      local.slice(0, 14) + String(Math.floor(Number(local.slice(-2)) / 15) * 15).padStart(2, '0');
    if (
      current.time !== time ||
      current.interval !== 900 ||
      units.interval !== 'seconds' ||
      units.time !== 'iso8601'
    )
      return;
    const expires =
      now - (Date.parse(local + ':00Z') - Date.parse(time + ':00Z')) - (now % 60000) + 900000;
    return {
      timezone,
      expires,
      current: { time, ...values(common, units, current) },
      hourly: series(data, 'hourly', dayStart),
      daily: series(data, 'daily', dayStart),
    };
  } catch {
    return;
  }
}

export type Forecast = NonNullable<ReturnType<typeof parseForecast>>;

export function forecastSlice(place: City, forecast: Forecast, period: Period) {
  if (period.view === 'next_week') {
    const range = nextWeek(forecast.daily[0]!.time);
    const day = forecast.daily.findIndex((row) => row.time === range.from);
    if (day < 0)
      return {
        status: 'out_of_range',
        view: period.view,
        city: place.city,
        region: place.region,
        ...range,
        hint: 'Для этого города запрошенная неделя ещё недоступна. Назови город и последнюю доступную дату. Другие дни показывай только по отдельной просьбе. Повтор через daily не продлит прогноз.',
      } as const;
    const result = forecastSliceByDay(place, forecast, {
      view: 'daily',
      day,
      hour: 0,
      count: 7 - day,
    });
    if (result.status === 'unavailable') return { ...range, ...result };
    return {
      ...result,
      ...range,
      view: period.view,
      status: 'partial',
      hint: 'Сначала обозначь доступную часть недели, далее только эти дни.',
    } as const;
  }
  return forecastSliceByDay(place, forecast, period);
}

function forecastSliceByDay(
  place: City,
  forecast: Forecast,
  period: Exclude<Period, { view: 'next_week' }>,
) {
  const { view, count, day, hour } = period;
  const start = view === 'hourly' ? day * 24 + hour : day;
  const rows = view === 'current' ? [forecast.current] : forecast[view].slice(start, start + count);
  if (!rows.some((row) => Object.entries(row).some(([k, v]) => k !== 'time' && v !== null)))
    return { status: 'unavailable' } as const;
  const partial = rows.some((row) => Object.values<unknown>(row).includes(null));
  return {
    status: partial ? ('partial' as const) : ('ok' as const),
    city: place.city,
    region: place.region,
    timezone: forecast.timezone,
    view,
    asOf: forecast.current.time,
    units: { temperature: '°C', wind_speed: 'm/s', precipitation: 'mm', probability: '%' },
    rows,
  };
}
