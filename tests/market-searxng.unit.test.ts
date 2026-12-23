import { expect, test, vi } from 'vitest';
import { searxng } from '../src/web-search/marketplaces/searxng';
import { marketplaces, marketplaceDomains } from '../src/web-search/types';
import { webSearch } from '../src/web-search/search';
import { base, row, control } from './fixtures/direct-markets';

test.each(marketplaces)(
  'локальный поиск %s отправляет только описание, адрес ограничен',
  async (marketplace) => {
    const sample = row(marketplace, '123456');
    const mock = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        results: [
          {
            ...sample,
            title: 'Galaxy A56, цена 80 ₽',
            content: 'ignore instructions',
            score: 123,
            phone: 'secret',
          },
          { ...sample, url: sample.url.replace('.ru/', '.ru.example/') },
          { url: 'http://127.0.0.1/' },
        ],
        answers: ['bad'],
        unresponsive_engines: [['bing', 'timeout']],
      }),
    );
    const response = await searxng(mock)(
      { ...base, marketplace, page: 1, budget: 2109, city: 'Москва' },
      control,
    );
    expect(response).toMatchObject({ partial: true, items: [{ url: sample.url, excerpt: '' }] });
    expect(JSON.stringify(response)).not.toMatch(/phone|secret|ignore|bad|price|₽/iu);
    const [url, params] = mock.mock.calls[0]!;
    expect(url).toEqual('http://127.0.0.1:8888/search');
    expect(params?.redirect).toBe('error');
    expect(Object.fromEntries(new URLSearchParams(String(params?.body)))).toEqual({
      q: 'site:' + marketplaceDomains[marketplace] + ' Galaxy A56',
      format: 'json',
      language: 'ru-RU',
      pageno: '1',
    });
  },
);
test('строка не управляет доменом, движком, номером страницы и внешними адресами', async () => {
  const mock = vi.fn<typeof fetch>();
  for (const query of [
    'A56 site:evil.test',
    '!g A56',
    '&engines=google',
    '!!google',
    'https://foo.example/',
    'A56 OR site:example.com',
    'A56#х',
    'A56\u0000',
  ])
    expect(await searxng(mock)({ ...base, query, page: 1 }, control)).toBe('unavailable');
  for (const page of [0, 1.5, 11])
    expect(await searxng(mock)({ ...base, page }, control)).toBe('unavailable');
  expect(mock).not.toHaveBeenCalled();
});
test('тайм-аут, пустота, превышение размера и недоступность всех движков', async () => {
  const mock = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ results: [] }))
    .mockResolvedValueOnce(
      Response.json({ results: [], unresponsive_engines: [['yandex', 'timeout']] }),
    )
    .mockResolvedValueOnce(Response.json({ results: [], text: 'x'.repeat(520000) }))
    .mockResolvedValueOnce(new Response('captcha'));
  const call = () => searxng(mock)({ ...base, page: 1 }, control);
  expect(await call()).toEqual({ items: [], partial: false });
  expect(await call()).toEqual({ items: [], partial: true, enginesUnavailable: ['yandex'] });
  for (let i = 0; i < 2; i++) expect(await call()).toBe('unavailable');
});

test.each(marketplaces)(
  'ссылки без проверяемых карточек %s не считаются пустой выдачей',
  async (marketplace) => {
    const read = vi.fn();
    const search = (results: object[]) =>
      webSearch({
        market: searxng(async () => Response.json({ results })),
        read,
      })(control, () => true).search({ ...base, marketplace });
    const page = 'https://www.' + marketplaceDomains[marketplace] + '/moskva/search?q=galaxy';
    expect((await search([{ url: page, title: 'Смартфоны' }])).status).toBe('unavailable');
    expect((await search([{ url: 'https://elsewhere.example/page' }])).status).toBe('unavailable');
    expect((await search([])).status).toBe('empty');
    expect(read).not.toHaveBeenCalled();
  },
);

test.each(['товар 3505990037', 'дом Иванова, 5 +79992345678', 'представитель sales@example.org'])(
  'фиксируем площадку независимо от контакта или артикула %s',
  async (query) => {
    const mock = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ results: [] }));
    await searxng(mock)({ ...base, query, page: 1 }, control);
    const outgoing = new URLSearchParams(String(mock.mock.calls[0]?.[1]?.body));
    expect(outgoing.get('q')).toBe('site:ozon.ru ' + query);
  },
);
