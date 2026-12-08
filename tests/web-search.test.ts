import { expect, test, vi } from 'vitest';
import { webSearch } from '../src/web-search/search';
import { serper } from '../src/web-search/serper';
import { tavily } from '../src/web-search/tavily';
import type { ProviderResult, SearchQuery } from '../src/web-search/types';

const candidate = { url: 'https://museum.example/schedule', title: 'Музей', excerpt: '' };
const query = { kind: 'facts', query: 'расписание музея' } as const;
const signal = new AbortController().signal;

function session(primary: ProviderResult) {
  const serper = vi.fn(async () => primary);
  const tavily = vi.fn(async () => [candidate]);
  const api = webSearch({
    serper,
    tavily,
    read: async (url) => ({
      kind: 'ok',
      url,
      type: 'text/html',
      body: Buffer.from('<p>Музей открывается в 11:00.</p>'),
    }),
  })(signal, () => true);
  return { api, serper, tavily };
}

test.each<ProviderResult>(['quota', 'unavailable', []])(
  'резерв для исхода %j вызывается один раз',
  async (primary) => {
    const { api, serper, tavily } = session(primary);
    const { found, round } = await api.search(query);
    expect(found[0]?.excerpt).toContain('11:00');
    expect(serper).toHaveBeenCalledTimes(1);
    expect(tavily).toHaveBeenCalledTimes(1);
    expect(await api.reserve(round!)).toEqual([]);
    expect(tavily).toHaveBeenCalledTimes(1);
  },
);

test('полезная выдача Serper оставляет резерв для уточнения, приватные ссылки не отправляются', async () => {
  const { api, serper, tavily } = session([candidate]);
  expect(await api.search({ ...query, query: 'https://vk.com/private' })).toEqual({
    found: [],
    round: undefined,
    status: 'denied',
  });
  expect(serper).not.toHaveBeenCalled();
  const { found, round } = await api.search(query);
  expect(found).toHaveLength(1);
  expect(tavily).not.toHaveBeenCalled();
  await api.reserve(round!);
  await api.reserve(round!);
  expect(tavily).toHaveBeenCalledTimes(1);
});

test('оба адаптера передают только параметры текстового поиска и нормализуют карточки', async () => {
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json({ organic: [{ title: 'Часы', link: 'https://ozon.ru/product/1' }] }),
    )
    .mockResolvedValueOnce(
      Response.json({ results: [{ title: 'Часы', url: 'https://ozon.ru/product/1' }] }),
    );
  const query: SearchQuery = {
    kind: 'product',
    query: 'квадратные часы с зелёным ремешком',
    marketplace: 'ozon',
  };
  expect(await serper('synthetic-serper', request)(query, signal)).toEqual(
    await tavily('synthetic-tavily', request)(query, signal),
  );
  const bodies = request.mock.calls.map(([, options]) => JSON.parse(String(options?.body)));
  expect(bodies[0]).toMatchObject({ q: 'квадратные часы с зелёным ремешком site:ozon.ru' });
  expect(bodies[1]).toMatchObject({ query: query.query, include_domains: ['ozon.ru'] });
});

test.each([
  ['video', 'video/mp4'],
  ['audio', 'audio/mpeg'],
  ['pdf', 'application/pdf'],
] as const)('проверяет реальный вид материала %s перед выдачей ссылки', async (kind, type) => {
  const requested = { ...candidate, url: 'https://museum.example/' + kind };
  const primary = vi.fn(async () => [candidate]);
  const backup = vi.fn(async () => [requested]);
  const api = webSearch({
    serper: primary,
    tavily: backup,
    read: async (url) => ({
      kind: 'ok',
      url,
      type: url === requested.url ? type : 'text/html',
      body: Buffer.from('<p>Анонс без самого материала</p>'),
    }),
  })(signal, () => true);

  const result = await api.search({ kind, query: 'лекция о Сатурне' });
  expect(primary).toHaveBeenCalledTimes(1);
  expect(backup).toHaveBeenCalledTimes(1);
  expect(result.found.map((item) => item.url)).toEqual([requested.url]);
});

test('при отказе двух поставщиков итог отмечен как недоступный без повторных вызовов', async () => {
  const primary = vi.fn(async () => 'unavailable' as const);
  const backup = vi.fn(async () => 'quota' as const);
  const api = webSearch({ serper: primary, tavily: backup })(signal, () => true);
  const result = await api.search(query);
  expect(result).toMatchObject({
    found: [],
    status: 'unavailable',
    round: { reserveUsed: true, attempts: { serper: 'unavailable', tavily: 'quota' } },
  });
  expect(await api.reserve(result.round!)).toEqual([]);
  expect(primary).toHaveBeenCalledTimes(1);
  expect(backup).toHaveBeenCalledTimes(1);
});

test('поисковики сохраняют адрес файла и подпись даже без страницы', async () => {
  const file = 'https://gallery.example/planet.png';
  const response = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ images: [{ imageUrl: file, title: 'Венера' }] }))
    .mockResolvedValueOnce(
      Response.json({
        results: [{ url: candidate.url, images: [{ url: file, description: 'Снимок Венеры' }] }],
        images: [file, { url: file + '?2', description: 'Второй снимок' }],
      }),
    );
  const request = { kind: 'image', query: 'Венера' } as const;
  expect(await serper('test', response)(request, signal)).toMatchObject([
    { url: file, imageUrl: file, title: 'Венера' },
  ]);
  expect(await tavily('test', response)(request, signal)).toMatchObject([
    { url: candidate.url, imageUrl: file, title: 'Снимок Венеры' },
    { url: file, imageUrl: file },
    { url: file + '?2', imageUrl: file + '?2', title: 'Второй снимок' },
  ]);
});
