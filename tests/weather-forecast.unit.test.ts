import { expect, test, vi } from 'vitest';
import { parseForecast, forecastSlice } from '../src/weather/forecast';
import { openMeteo } from '../src/weather/open-meteo';
import { weatherData, weatherNow, voronezh } from './fixtures/weather';
import type { publicResources } from '../src/web-search/public-resource';

test('к единственному адресу передаются центр города и фиксированные поля', async () => {
  const read = vi.fn<ReturnType<typeof publicResources>>(async (url, opts) => {
    expect(opts.types('application/json; charset=UTF-8')).toBe(true);
    expect(opts.redirect?.(new URL('https://example.org'))).toBe(false);
    return {
      kind: 'ok',
      type: 'application/json',
      body: Buffer.from(JSON.stringify(weatherData())),
      url,
    };
  });
  const get = openMeteo(read, () => weatherNow);
  const ctrl = new AbortController();
  const forecast = await get(voronezh, ctrl.signal, () => true);
  expect(forecast).toMatchObject({
    current: {
      temperature_2m: -9.5,
      apparent_temperature: -13.8,
      wind_speed_10m: 1.7,
      precipitation: 0,
      condition: 'пасмурно',
    },
    expires: weatherNow + 11 * 60000,
  });
  const url = new URL(read.mock.calls[0]![0]);
  expect(url.origin + url.pathname).toBe('https://api.open-meteo.com/v1/forecast');
  expect(Object.fromEntries(url.searchParams)).toEqual({
    latitude: '51.6593',
    longitude: '39.1969',
    timezone: 'auto',
    forecast_days: '7',
    wind_speed_unit: 'ms',
    current: expect.stringContaining('apparent_temperature'),
    hourly: expect.stringContaining('precipitation_probability'),
    daily: expect.stringContaining('temperature_2m_min'),
  });
  await get(voronezh, ctrl.signal, () => false);
  ctrl.abort();
  await get(voronezh, ctrl.signal, () => true);
  expect(read).toHaveBeenCalledTimes(1);
});
test('в срез попадают только нужные местные часы или дни, пропуски отмечены', () => {
  const d = weatherData();
  d.hourly.weather_code[24] = 884;
  d.hourly.temperature_2m[24] = null;
  const f = parseForecast(d, weatherNow)!;
  expect(f.hourly).toHaveLength(168);
  expect(f.daily).toHaveLength(7);
  expect(forecastSlice(voronezh, f, { view: 'hourly', day: 0, hour: 23, count: 2 })).toMatchObject({
    status: 'partial',
    rows: [
      { time: '2026-12-17T23:00', precipitation: 0, precipitation_probability: 30 },
      { time: '2026-12-18T00:00', condition: null, temperature_2m: null },
    ],
  });
  expect(forecastSlice(voronezh, f, { view: 'daily', day: 6, hour: 0, count: 1 })).toMatchObject({
    rows: [{ time: '2026-12-23', temperature_2m_min: -12, temperature_2m_max: -5 }],
  });
});
test('тайм-аут, 429, повреждённый ответ и отказ не превращаются в прогноз', async () => {
  const read = vi
    .fn<ReturnType<typeof publicResources>>()
    .mockResolvedValueOnce({ kind: 'limit', reason: 'timeout' })
    .mockResolvedValueOnce({ kind: 'unavailable' })
    .mockResolvedValueOnce({ kind: 'denied' })
    .mockImplementationOnce(async (url) => ({
      kind: 'ok',
      url,
      body: Buffer.from('broken'),
      type: 'application/json',
    }))
    .mockRejectedValueOnce(new Error('429'));
  const get = openMeteo(read);
  for (let i = 0; i < 5; i++)
    expect(await get(voronezh, new AbortController().signal, () => true)).toBeUndefined();
});
test('нельзя использовать старые часы, неверные единицы и сдвинутые или неполные ряды', () => {
  const d = weatherData();
  expect(parseForecast(d, weatherNow + 15 * 60000)).toBeUndefined();
  expect(parseForecast({ ...d, timezone: 'bad' }, weatherNow)).toBeUndefined();
  d.hourly_units.wind_speed_10m = 'km/h';
  expect(parseForecast(d, weatherNow)).toBeUndefined();
  d.hourly_units.wind_speed_10m = 'm/s';
  d.daily.time[2] = d.daily.time[1]!;
  expect(parseForecast(d, weatherNow)).toBeUndefined();
  d.daily.time[2] = '2026-12-19';
  d.hourly.precipitation.pop();
  expect(parseForecast(d, weatherNow)).toBeUndefined();
});

test('пустой ряд не порождает температуру, нулевая вероятность остаётся значением', () => {
  const raw = weatherData();
  raw.daily.temperature_2m_min[0] = null;
  raw.daily.temperature_2m_max[0] = null;
  raw.daily.weather_code[0] = null;
  raw.daily.precipitation_probability_max[0] = null;
  const period = { view: 'daily', day: 0, hour: 0, count: 1 } as const;
  expect(forecastSlice(voronezh, parseForecast(raw, weatherNow)!, period)).toEqual({
    status: 'unavailable',
  });
  raw.daily.precipitation_probability_max[0] = 0;
  expect(forecastSlice(voronezh, parseForecast(raw, weatherNow)!, period)).toMatchObject({
    status: 'partial',
    rows: [{ precipitation_probability_max: 0 }],
  });
});

test('Следующая неделя по месту города не заменяется ближайшими семью днями', () => {
  const localForecast = (day: string) =>
    parseForecast(weatherData(day + 'T00:00'), Date.parse(day + 'T00:04:00+03:00'))!;
  const monday = localForecast('2026-12-21');
  const next = forecastSlice(voronezh, monday, { view: 'next_week' });
  expect(next).toMatchObject({
    status: 'out_of_range',
    city: voronezh.city,
    view: 'next_week',
    from: '2026-12-28',
    through: '2027-01-03',
    availableThrough: '2026-12-27',
  });
  expect(next).not.toHaveProperty('rows');
  const daily = forecastSlice(voronezh, monday, { view: 'daily', day: 0, count: 7, hour: 0 });
  if (!('rows' in daily)) throw Error('Нет семи дней');
  expect(daily.rows).toHaveLength(7);
  const sunday = forecastSlice(voronezh, localForecast('2026-12-27'), { view: 'next_week' });
  expect(sunday).toMatchObject({
    status: 'partial',
    from: '2026-12-28',
    through: '2027-01-03',
    availableThrough: '2027-01-02',
  });
  if (!('rows' in sunday)) throw Error('Нет доступных дат');
  expect(sunday.rows?.map((row) => row.time)).toEqual([
    '2026-12-28',
    '2026-12-29',
    '2026-12-30',
    '2026-12-31',
    '2027-01-01',
    '2027-01-02',
  ]);
});
