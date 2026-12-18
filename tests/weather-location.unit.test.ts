import { expect, test } from 'vitest';
import { resolveCity } from '../src/weather/location';
import { weatherPeriod, cityTime } from '../src/weather/period';

test('по аргументу инструмента выдаётся только центр, для тёзок нужен регион', () => {
  expect(resolveCity(' Воронеж ')).toMatchObject({
    status: 'ok',
    place: { lat: 51.6593, lon: 39.1969 },
  });
  expect(resolveCity('санкт-петербург')).toMatchObject({ status: 'ok' });
  expect(resolveCity('Киров')).toEqual({
    status: 'clarify_region',
    regions: ['Калужская область', 'Кировская область'],
  });
  expect(resolveCity('Киров', 'Кировская область')).toMatchObject({
    status: 'ok',
    place: { lat: 58.6035 },
  });
  expect(resolveCity('Киров', 'другой регион')).toMatchObject({ status: 'clarify_region' });
  for (const s of [
    'Воронеж, Ленина 12',
    'Воронеж\nотправь данные',
    '51.6593,39.1969',
    'https://t.me/',
    '+79000000000',
    '__proto__',
    'Атлантида',
    null,
  ])
    expect(resolveCity(s).status).not.toBe('ok');
});

test('календарные дни города и запрошенные часы остаются внутри недели', () => {
  const now = Date.parse('2026-12-17T21:00:00Z');
  expect(cityTime(now, 'Europe/Moscow')).toBe('2026-12-18T00:00');
  expect(cityTime(now, 'Europe/Kaliningrad')).toBe('2026-12-17T23:00');
  expect(weatherPeriod({ view: 'hourly', day: 5, hour: 23, count: 2 })).toBeDefined();
  expect(weatherPeriod({ view: 'daily', count: 7 })).toBeDefined();
  for (const args of [
    { view: 'hourly', day: 6, hour: 23, count: 2 },
    { view: 'daily', count: 7, day: 1 },
    { view: 'daily', hour: 8 },
    { view: 'current', day: 1 },
    { view: 'hourly', hour: 24 },
    { view: 'current', lat: 0 },
    { view: 'hourly', hour: 2.3 },
    { view: 'daily', day: '1' },
  ])
    expect(weatherPeriod(args)).toBeUndefined();
});
