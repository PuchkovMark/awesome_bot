import { expect, test, vi } from 'vitest';
import { weatherService } from '../src/weather/session';
import { parseForecast, type Forecast } from '../src/weather/forecast';
import { weatherNow, weatherData, voronezh } from './fixtures/weather';

const data = parseForecast(weatherData(), weatherNow)!;
const signal = () => new AbortController().signal;
const tula = { city: 'Тула', region: 'Тульская область', lat: 54.19, lon: 37.62 };

test('публичные данные имеют общий срок до смены интервала, допуск остаётся у каждого запроса', async () => {
  let now = weatherNow;
  const read = vi.fn(async () => data);
  const service = weatherService(read, () => now);
  const a = service(signal(), () => true),
    b = service(signal(), () => true);
  const pair = await Promise.all([a(voronezh), b(voronezh)]);
  expect(pair.map((r) => r.kind)).toEqual(['loaded', 'shared']);
  expect((await b(voronezh)).kind).toBe('cached');
  expect((await service(signal(), () => false)(voronezh)).kind).toBe('denied');
  expect(read).toHaveBeenCalledTimes(1);
  await b(tula);
  expect(read).toHaveBeenCalledTimes(2);
  now = data.expires;
  expect((await a(voronezh)).kind).toBe('unavailable');
  expect(read).toHaveBeenCalledTimes(3);
  expect((await a(voronezh)).kind).toBe('unavailable');
  expect(read).toHaveBeenCalledTimes(3);
  now = weatherNow;
  expect((await weatherService(read, () => now)(signal(), () => true)(voronezh)).kind).toBe(
    'loaded',
  );
});
test('отмена одного получателя не отменяет чужое чтение, отзыв закрывает результат', async () => {
  const d = Promise.withResolvers<Forecast>();
  const service = weatherService(
    async () => d.promise,
    () => weatherNow,
  );
  const ctrl = new AbortController();
  let active = true;
  const first = service(ctrl.signal, () => true)(voronezh);
  const second = service(signal(), () => true)(voronezh);
  const third = service(signal(), () => active)(voronezh);
  ctrl.abort();
  active = false;
  expect((await first).kind).toBe('denied');
  d.resolve(data);
  expect((await second).kind).toBe('shared');
  expect((await third).kind).toBe('denied');
});
test('последняя отмена прерывает поставщика, после сбоя новое обращение работает', async () => {
  let stopped = false;
  const read = vi.fn(async (_city: typeof voronezh, s: AbortSignal) => {
    s.addEventListener('abort', () => {
      stopped = true;
    });
    return Promise.withResolvers<Forecast>().promise;
  });
  const service = weatherService(read, () => weatherNow);
  const ctrl = new AbortController();
  const first = service(ctrl.signal, () => true)(voronezh);
  await Promise.resolve();
  ctrl.abort();
  expect((await first).kind).toBe('denied');
  expect(stopped).toBe(true);
  read.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(data);
  const bad = service(signal(), () => true);
  expect((await bad(tula)).kind).toBe('unavailable');
  expect((await bad(tula)).kind).toBe('unavailable');
  expect((await service(signal(), () => true)(tula)).kind).toBe('loaded');
  expect(read).toHaveBeenCalledTimes(3);
});
test('ограничение частоты включает неудачные обращения', async () => {
  let now = weatherNow;
  const read = vi.fn(async () => undefined);
  const service = weatherService(read, () => now);
  for (let i = 0; i < 250; i++) await service(signal(), () => true)(voronezh);
  expect((await service(signal(), () => true)(voronezh)).kind).toBe('limit');
  expect(read).toHaveBeenCalledTimes(250);
  now += 60000;
  expect((await service(signal(), () => true)(voronezh)).kind).toBe('unavailable');
});

test('новая местная дата не использует вчерашний прогноз', async () => {
  let now = Date.parse('2026-12-17T20:59:59.900Z');
  const read = vi.fn(async () =>
    parseForecast(
      weatherData(
        now < Date.parse('2026-12-17T21:00:00Z') ? '2026-12-17T23:45' : '2026-12-18T00:00',
      ),
      now,
    ),
  );
  const session = weatherService(read, () => now)(signal(), () => true);
  expect(await session(voronezh)).toMatchObject({
    kind: 'loaded',
    data: { current: { time: '2026-12-17T23:45' } },
  });
  now += 100;
  expect(await session(voronezh)).toMatchObject({
    kind: 'loaded',
    data: { current: { time: '2026-12-18T00:00' } },
  });
  expect(read).toHaveBeenCalledTimes(2);
});
