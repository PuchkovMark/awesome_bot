import { expect, test, vi } from 'vitest';
import { webSearch } from '../src/web-search/search';
import { forecast, listings } from './fixtures/search-mcp/voronezh';
import { experiment } from './fixtures/search-mcp/experimental-mcp';
import { agrees, localHours, offer, regularWeb, sources } from './helpers/local-events';
import { answer, fixture } from './helpers/application-response-fixture';

test('186. Инициатива в активной беседе не открывает доступ к афише и прогнозу', async () => {
  const search = vi.fn(async () => []);
  const app = await fixture({
    active: true,
    webSearch: webSearch({ serper: search, tavily: search }),
  });
  try {
    app.assess.mockResolvedValueOnce({ ...answer, text: 'ответить' });
    app.complete.mockResolvedValueOnce({
      ...answer,
      text: 'Я бы на всякий случай выбрал помещение.',
    });
    const id = app.submit('У кого есть идея, куда сходить в Воронеже, если будет дождь?');
    const trace = await app.trace(id, 10000);
    expect(trace.payload.route?.kind).toBe('initiative');
    expect(trace.payload.publication.status).toBe('delivered');
    expect(JSON.stringify(app.complete.mock.calls[0]![0].tools)).not.toMatch(
      /serper_search|tavily_search|web_search|search_events|openmeteo/u,
    );
    expect(app.complete).toHaveBeenCalledOnce();
    expect(search).not.toHaveBeenCalled();
    expect(app.sends).toHaveLength(1);
  } finally {
    await app.close();
  }
}, 15000);

const hourly = localHours(forecast);
const play = listings.find((e) => e.id === '6vt07zne')!;
const evidence = sources.get(play.id)!;
const venue = { ...evidence, indoors: true, address: 'Условная сцена, зал 2' };

test('186. Почасовые данные проверяются по 24 отметкам в местном времени Воронежа', () => {
  const local = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Europe/Moscow',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
  expect(hourly).toHaveLength(24);
  for (const [i, h] of hourly.entries()) {
    const utc = Date.UTC(2026, 11, 19, i - 3);
    expect(h.to).toBe(utc);
    expect(h.from).toBe(utc - 3600000);
    const j = forecast.hourly.time.indexOf(local.format(utc).replace(' ', 'T'));
    expect(j).toBe(i);
    expect(h.temperature).toBe(forecast.hourly.temperature_2m[j]);
    expect(h.chance).toBe(forecast.hourly.precipitation_probability[j]);
  }
  expect(localHours({ ...forecast, utc_offset_seconds: 0 })).toEqual([]);
  const duplicate = structuredClone(forecast);
  duplicate.hourly.time[19] = duplicate.hourly.time[20]!;
  expect(localHours(duplicate)).toHaveLength(22);
});

test('186. Двадцать результатов афиши сверяются с обычным поиском по известным источникам', async () => {
  expect(new Set(listings.map((e) => e.id)).size).toBe(20);
  const observed = await Promise.all(
    listings.map(async (event) => {
      const origin = sources.get(event.id);
      return {
        web: await regularWeb(origin),
        id: event.id,
        mcp: agrees(event, origin),
        full: offer(event, origin, hourly, 120).status === 'matched',
        differentAge: origin?.age !== undefined && origin.age !== event.age,
      };
    }),
  );
  expect(observed.filter((o) => o.web.exact)).toHaveLength(13);
  expect(observed.filter((o) => o.mcp)).toHaveLength(10);
  expect(observed.filter((o) => o.web.exact && !o.mcp).map((o) => o.id)).toEqual([
    '8pvcsep0',
    '3bmjje8k',
    'qmx3k6vm',
  ]);
  expect(observed.filter((o) => o.differentAge).map((o) => o.id)).toEqual([
    '6dkr27v9',
    'gxhw70st',
    'q04kthe6',
    '3n3bwm9j',
  ]);
  expect(observed.filter((o) => o.full)).toEqual([]);
  expect(observed.reduce((n, o) => n + o.web.queries, 0)).toBe(20);
  expect(observed.reduce((n, o) => n + o.web.pages, 0)).toBe(13);
  expect(listings.filter((e) => e.all_day)).toHaveLength(6);
});

test('186. Вероятность осадков относится к предшествующему часу, минимум каталога не гарантирует билет', () => {
  const partial = offer(play, venue, hourly, 120);
  expect(partial).toMatchObject({
    status: 'partial',
    lowerBound: 900,
    rub: undefined,
    probabilities: [6, 4],
  });
  expect(partial.note).toContain('не подтверждена');
  expect(offer(play, { ...venue, exactRub: 1300 }, hourly, 120)).toMatchObject({
    status: 'partial',
    rub: undefined,
  });
  const free = offer({ ...play, from: 0 }, { ...venue, exactRub: 0 }, hourly, 61);
  expect(free).toMatchObject({ status: 'matched', rub: 0, probabilities: [6, 4] });
  expect(free.note).toContain('проверьте');
  expect(offer(play, { ...venue, exactRub: 900, indoors: false }, hourly, 120)).toMatchObject({
    status: 'partial',
  });
  expect(offer(play, { ...venue, exactRub: 900, age: '' }, hourly, 120)).toMatchObject({
    status: 'partial',
  });
});

test('186. Другой город, одноимённый спектакль, отмена, чужой сеанс и другая ссылка не подтверждают условия', () => {
  for (const candidate of [
    { ...play, city: 'Уфа' },
    { ...play, id: 'another' },
    { ...play, all_day: true },
    { ...play, starts_at: '2026-12-19T20:00:00+03:00' },
    { ...play, url: listings[0]!.url },
    { ...play, url: 'https://spontanno.space/voronezh/theatre/other--' + play.id },
  ])
    expect(agrees(candidate, evidence)).toBe(false);
  for (const origin of [
    { ...venue, city: 'Москва' },
    { ...venue, cancelled: true },
    { ...venue, id: 'another' },
    { ...venue, url: 'https://example.test/' },
    { ...venue, starts: '2026-12-20T18:00:00+03:00' },
  ])
    expect(offer(play, { ...origin, exactRub: 100 }, hourly, 120)).toMatchObject({
      status: 'partial',
      link: undefined,
      rub: undefined,
    });
});

test('186. При отказе прогноза остаётся проверенный сеанс, без подтверждения сеанса остаётся общий прогноз', () => {
  const event = offer(play, { ...venue, exactRub: 900 }, [], 120);
  expect(event).toMatchObject({ status: 'partial', rub: 900, link: venue.url, probabilities: [] });
  expect(event.note).toContain('прогноза');
  expect(offer(play, undefined, hourly, 120)).toMatchObject({
    status: 'partial',
    link: undefined,
    probabilities: [],
  });
  expect(offer(play, undefined, hourly, 120).dayForecast).toHaveLength(24);
});

test('186. У MCP только параметры открытой афиши, нет публикации и повтора сверх шести операций', async () => {
  const grant = {
    service: 'events' as const,
    name: 'search_events',
    args: { city: 'Воронеж', date_from: '2026-12-19', date_to: '2026-12-20', limit: 20 },
    urls: ['https://spontanno.space/mcp'],
  };
  const transport = vi.fn(async (url: URL) => ({
    kind: 'ok' as const,
    url: url.href,
    type: 'application/json',
    body: Buffer.from(JSON.stringify({ result: { structuredContent: { events: listings } } })),
  }));
  const lab = experiment({
    signal: new AbortController().signal,
    remainingMs: 28000,
    current: () => true,
    grants: [grant],
    resolve: async () => [{ address: '93.184.216.34', family: 4 }],
    transport,
  });
  const run = (read: (url: string) => Promise<Buffer>) =>
    read(grant.urls[0]!).then(
      (buffer) => JSON.parse(buffer.toString()).result.structuredContent.events as typeof listings,
    );
  for (const extra of [
    { text: 'Переписка' },
    { peer: 42 },
    { latitude: 51.672345 },
    { file: 'личный.docx' },
  ])
    expect(await lab.call({ ...grant, args: { ...grant.args, ...extra } }, run)).toEqual({
      status: 'denied',
    });
  expect(await lab.call({ ...grant, name: 'create_shortlist' }, run)).toEqual({ status: 'denied' });
  expect(transport).not.toHaveBeenCalled();
  for (let i = 0; i < 6; i++)
    expect(await lab.call(grant, run)).toEqual({ status: 'ok', value: listings });
  expect(await lab.call(grant, run)).toEqual({ status: 'limit' });
  expect(transport).toHaveBeenCalledTimes(6);
});
