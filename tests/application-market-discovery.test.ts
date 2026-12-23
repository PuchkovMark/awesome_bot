import { productClient } from './helpers/product-check';
import { expect, test, vi } from 'vitest';
import { webSearch } from '../src/web-search/search';
import { searxng } from '../src/web-search/marketplaces/searxng';
import { requestPrivacy } from '../src/web-search/request-privacy';
import { photoProductGate } from '../src/web-search/photo-product-query';
import { control, card, row } from './fixtures/direct-markets';
import { fixture } from './helpers/application-response-fixture';
import { searchTurn } from './helpers/search-turn';

test('при отзыве фото карточка не открывается, ключи и подпись не передаются', async () => {
  let current = true;
  const gate = photoProductGate(async () => current);
  const privacy = requestPrivacy(gate);
  const read = vi.fn(),
    serper = vi.fn(),
    tavily = vi.fn();
  const request = vi.fn<typeof fetch>(async () => {
    current = false;
    return Response.json({ results: [row('ozon', '999')] });
  });
  const session = webSearch({ market: searxng(request), serper, tavily, read })(
    control,
    () => true,
    undefined,
    undefined,
    privacy,
  );
  const issued = gate.issue({
    category: 'насос',
    brand: 'Grundfos',
    model: 'UPS 25-40 180',
    scope: 'ozon',
  })!;
  for (const query of [
    { ...issued, query: 'Пётр заказ Z523' },
    { ...issued, city: 'Дом 8' },
    { ...issued, marketplace: 'avito' as const },
  ])
    expect((await session.search(query)).status).toBe('denied');
  expect(request).not.toHaveBeenCalled();
  expect((await session.search(issued)).found).toEqual([]);
  const [url, init] = request.mock.calls[0]!;
  expect(url).toBe('http://127.0.0.1:8888/search');
  expect(Object.fromEntries(new URLSearchParams(String(init?.body)))).toEqual({
    q: 'site:ozon.ru насос Grundfos UPS 25-40 180',
    format: 'json',
    language: 'ru-RU',
    pageno: '1',
  });
  expect(init?.headers).not.toHaveProperty('authorization');
  expect(request).toHaveBeenCalledTimes(1);
  for (const mock of [read, serper, tavily]) expect(mock).not.toHaveBeenCalled();
});
test('подбор по названию на Ozon с отказом одного поисковика, одна карточка и одно сообщение', async () => {
  const url = row('ozon', '3505990037').url;
  const request = vi.fn<typeof fetch>(async () =>
    Response.json({
      results: [
        { url, title: 'Whey Not?' },
        { url: url + '?utm_medium=search', title: 'Whey Not?' },
      ],
      unresponsive_engines: [['bing', 'timeout']],
    }),
  );
  const read = vi.fn(async (address: string) =>
    card(
      address,
      'Безалкогольный протеиновый лагер Whey Not?',
      'Цена 1 675 ₽',
      '<p>По карте 1 508 ₽</p>',
    ),
  );
  const app = await fixture({
    taskChoiceClient: productClient({ markets: ['ozon'] }),
    webSearch: webSearch({ market: searxng(request), read }),
  });
  try {
    const turn = await searchTurn(
      app,
      'Проверь на Ozon протеиновое пиво',
      'product_search',
      { query: 'протеиновое пиво' },
      (data) => data.results[0].title + ' [[material:' + data.results[0].ref + ']]',
    );
    expect(turn.actual.status).toBe('partial');
    expect(turn.actual.pages[0].enginesUnavailable).toEqual(['bing']);
    expect(turn.actual.results[0].offer).toMatchObject({ price: 1675, conditionalPrice: 1508 });
    expect(turn.sent.text).toContain(url);
    expect(read).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledTimes(1);
  } finally {
    await app.close();
  }
}, 30000);
