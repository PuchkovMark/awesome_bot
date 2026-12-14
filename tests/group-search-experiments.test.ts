import { expect, test, vi } from 'vitest';
import type { ToolContext } from '../src/contracts/index';
import { codeModeTools } from '../src/tools/code-mode';
import type { RuntimeTool } from '../src/tools/registry';
import { experiment, type Grant } from './fixtures/search-mcp/experimental-mcp';
import {
  checkEvent,
  events,
  localHours,
  references,
  saturn,
  sampleAnswer,
  weather,
} from './fixtures/search-mcp/group-experiments';

const evening = '2026-12-19';
const claims = {
  events: {
    service: 'events',
    name: 'search_events',
    args: {
      city: 'Москва',
      date_from: evening,
      date_to: evening,
      time_from: '18:00',
      price_max: 1500,
    },
    urls: ['https://spontanno.space/mcp'],
  },
  weather: {
    service: 'weather',
    name: 'openmeteo_get_forecast',
    args: {
      latitude: 55.75,
      longitude: 37.62,
      timezone: 'Europe/Moscow',
      start_date: evening,
      end_date: evening,
    },
    urls: ['https://api.open-meteo.com/v1/forecast'],
  },
  wiki: {
    service: 'wiki',
    name: 'wikipedia_get_summary',
    args: { title: 'Сатурн', language: 'ru' },
    urls: [new URL('https://ru.wikipedia.org/api/rest_v1/page/summary/Сатурн').href],
  },
} satisfies Record<string, Grant>;

const answers = {
  events: sampleAnswer('moscow-list'),
  weather: sampleAnswer('forecast-moscow'),
  wiki: sampleAnswer('saturn-summary'),
};

test('сеанс подтверждается по ID, городу, возрасту, цене и местным часам', () => {
  const chosen = events.moscow;
  const validate = (detail?: typeof chosen, age = 14) =>
    checkEvent({ ...chosen, sessions: 1 }, detail, 'Москва', evening, 1500, age);
  expect(validate(chosen)).toMatchObject({
    status: 'ok',
    age: '12+',
    price: { from: 1000, to: 4500 },
    partial: true,
  });
  expect(validate(chosen)).not.toHaveProperty('sessions');
  expect(checkEvent(chosen, chosen, 'Москва', evening, 1500, 18, true).status).toBe('unverified');
  expect(checkEvent(events.spb, events.spb, events.spb.city, evening, 1500, 18, true).status).toBe(
    'ok',
  );
  expect(validate(chosen, 11).status).toBe('unverified');
  expect(validate().status).toBe('unverified');
  expect(validate(events.spb).status).toBe('unverified');
  expect(validate({ ...chosen, starts_at: '2026-12-20T18:00:00+03:00' }).status).toBe('unverified');
  expect(validate({ ...chosen, price: { from: 900, to: 4500 } }).status).toBe('unverified');
  expect(checkEvent(chosen, chosen, undefined, evening, 1500, 20).status).toBe('clarify');
  expect(
    checkEvent({ ...chosen, url: 'https://spontanno.space/' }, chosen, 'Москва', evening, 1500, 20)
      .status,
  ).toBe('unverified');
});

test('прогноз на вечер берётся для города события, различаем смещение и день', () => {
  const date = events.moscow.starts_at.slice(0, 10);
  const other = localHours.map((h) => ({ ...h, time: h.time.replace('+03:00', '+00:00') }));
  const observed = weather(events.moscow.city, date, [...localHours, ...other]);
  expect(observed).toMatchObject({
    city: 'Москва',
    zone: 'Europe/Moscow',
    partial: false,
    hourly: localHours,
  });
  expect(weather('Москва', '2026-12-20', localHours)).toMatchObject({ hourly: [], partial: true });
  expect(weather('Москва', evening, Array(3).fill(localHours[0])).partial).toBe(true);
});

test('у примечаний сохраняется редакция статьи. Одна страница не подтверждает факт', () => {
  const first = { revision: saturn.revision, offset: 0, received: 25 };
  expect(references(saturn, first)).toMatchObject({
    status: 'ok',
    total: 175,
    more: true,
    partial: true,
  });
  expect(references(saturn, { ...first, offset: 25 })).toMatchObject({ status: 'ok', more: true });
  expect(references(saturn, { ...first, revision: '155968299' }).status).toBe('unverified');
  expect(references(saturn, { ...first, offset: 150 })).toMatchObject({
    more: false,
    partial: true,
  });
  expect(references(saturn, { ...first, received: 0 }).status).toBe('unverified');
});

const invoke = async (tool: RuntimeTool, args: Record<string, unknown>) =>
  tool.execute(args, {} as ToolContext, {
    name: tool.name,
    id: 'lab',
    arguments: JSON.stringify(args),
  });
test.each([
  { keys: ['events'], attempts: 1 },
  { keys: ['weather'], attempts: 1 },
  { keys: ['wiki'], attempts: 1 },
  { keys: ['events', 'weather'], attempts: 2 },
  { keys: ['weather'], attempts: 0 },
])(
  'реальный каталог и run_code с подменой сети, $keys, внешних чтений $attempts',
  async ({ keys, attempts }) => {
    const signal = new AbortController().signal;
    const transport = vi.fn(async (url: URL) => {
      const resource = Object.entries(claims).find(
        ([, claim]) => new URL(claim.urls[0]!).href === url.href,
      );
      if (!resource) throw Error('Чтение не разрешено');
      const value = answers[resource[0] as keyof typeof claims];
      return {
        kind: 'ok' as const,
        url: url.href,
        type: 'application/json',
        body: Buffer.from(JSON.stringify(value)),
      };
    });
    const lab = experiment({
      signal,
      remainingMs: 28000,
      current: () => true,
      grants: attempts ? [claims.events, claims.weather, claims.wiki] : [claims.events],
      resolve: async () => [{ address: '93.184.216.34', family: 4 }],
      transport,
    });
    const [discover, run] = codeModeTools({
      help: false,
      signal: () => signal,
      current: () => true,
      groupCatalog: true,
      schemas: async () => [
        {
          name: 'web_search',
          description: 'Публичное чтение на стенде',
          parameters: {
            type: 'object',
            properties: { query: { type: 'string' } },
            additionalProperties: false,
          },
        },
      ],
      async execute(name, params, issued, current) {
        if (!current() || !issued.some((t) => t.name === name))
          return { outcome: 'denied', text: '{}' };
        const key = JSON.parse(params).query as keyof typeof claims;
        const claim = claims[key];
        const result = await lab.call(claim, async (read) =>
          JSON.parse((await read(new URL(claim.urls[0]!).href)).toString('utf8')),
        );
        if (result.status !== 'ok') return { outcome: 'denied', text: '{}' };
        return { outcome: 'success', text: JSON.stringify(result.value) };
      },
    });
    const catalog = await invoke(discover!, { query: 'web_search' });
    expect(catalog.text).toContain('web_search');
    expect(catalog.text).not.toContain('search_events');
    const code =
      'return [' +
      keys.map((key) => 'await callTool("web_search",{query:"' + key + '"})').join(',') +
      ']';
    const result = await invoke(run!, { code, finish: true });
    expect(transport).toHaveBeenCalledTimes(attempts);
    expect(Boolean(result.readyForAnswer)).toBe(attempts > 0);
    if (attempts)
      expect(JSON.parse(result.text)).toEqual(
        keys.map((key) => answers[key as keyof typeof claims]),
      );
  },
);
