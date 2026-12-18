import { test, expect, vi } from 'vitest';
import { authorizationFixture } from './helpers/authorization-fixture';
import { scopeForService } from './helpers/connection-scope';
import { FakeAdapter } from './helpers/fake-adapters';
import { createToolRegistry } from '../src/tools/registry';
import { weatherTool } from '../src/tools/weather';
import { weatherService } from '../src/weather/session';
import { parseForecast } from '../src/weather/forecast';
import { weatherData, weatherNow } from './fixtures/weather';
import { fitsToolEnvelope } from '../src/core/agent-loop/delegation-result';
import { safeEvent } from '../src/logger/sanitize';

test('погода проверяет выдачу, чат, поля и отзыв, сутки по часам входят в бюджет', async () => {
  const f = await authorizationFixture();
  try {
    const platform = 'test-a' as const,
      chatId = 'test-a:one' as const,
      userId = 'test-a:actor' as const;
    const scope = scopeForService(f.service, chatId);
    const principal = f.service.context({ scope, userId });
    const ctx = {
      platform,
      adapter: new FakeAdapter(platform),
      chatId,
      userId,
      authorization: principal,
      isAdmin: false as const,
    };
    const read = vi.fn(async () => parseForecast(weatherData(), weatherNow));
    let allowed = true;
    const active = () => allowed;
    const session = weatherTool(
      principal,
      weatherService(read, () => weatherNow)(new AbortController().signal, active),
      active,
      vi.fn(),
    );
    const reg = createToolRegistry([session.tool], ctx, () => true);
    const issued = await reg.schemas(true);
    const args = { city: 'Воронеж', view: 'hourly', hour: 0, count: 24 };
    const call = (obj: object) => ({
      name: 'get_weather',
      id: 'w',
      arguments: JSON.stringify(obj),
    });
    expect((await reg.execute(call(args), [])).outcome).toBe('denied');
    const other = createToolRegistry(
      [session.tool],
      { ...ctx, chatId: 'test-a:other' },
      () => true,
    );
    expect((await other.execute(call(args), issued)).outcome).toBe('denied');
    for (const arg of [
      { ...args, url: 'https://example.com' },
      { ...args, lat: 1 },
      { ...args, city: 'Воронеж, улица 1' },
      { ...args, city: 'Киров' },
    ])
      await reg.execute(call(arg), issued);
    expect(read).not.toHaveBeenCalled();
    const result = await reg.execute(call(args), issued, true);
    expect(result.outcome).toBe('success');
    expect(JSON.parse(result.text).rows).toHaveLength(24);
    expect(fitsToolEnvelope('w', result.text)).toBe(true);
    expect(read).toHaveBeenCalledTimes(1);
    allowed = false;
    expect(result.current?.()).toBe(false);
    expect((await reg.execute(call(args), issued)).outcome).toBe('denied');
    expect(session.finish({ text: 'Вчера', sources: [], photos: [] }).text).toBe('');
  } finally {
    await f.close();
  }
});
test('безопасная диагностика не раскрывает город, слова и координаты', () => {
  const event = { event: 'get_weather', outcome: 'cached', durationMs: 4 };
  expect(safeEvent({ ...event, city: 'Тула', text: 'секрет', lat: 51 })).toEqual(event);
  expect(safeEvent({ ...event, outcome: 'секрет' })).toBeUndefined();
});
