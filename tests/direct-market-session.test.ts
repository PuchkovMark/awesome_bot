import { expect, test, vi } from 'vitest';
import { webSearch } from '../src/web-search/search';
import { marketplaces, type Marketplace } from '../src/web-search/types';
import type { MarketQuery } from '../src/web-search/marketplaces/types';
import { control, base, row, card } from './fixtures/direct-markets';

test.each(marketplaces)(
  'строго одна площадка %s и никакой передачи поставщикам по ключу',
  async (marketplace) => {
    const serper = vi.fn(),
      tavily = vi.fn();
    const market = vi.fn(async () => [row(marketplace, '123456')]);
    const read = vi.fn(async (url: string) => card(url));
    const session = webSearch({ market, read, serper, tavily })(control, () => true);
    const first = await session.search({ ...base, marketplace });
    await session.search({ ...base, marketplace });
    await session.reserve(first.round!);
    expect(market).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(1);
    expect(serper).not.toHaveBeenCalled();
    expect(tavily).not.toHaveBeenCalled();
  },
);
test('курсор не переносится на другой запрос и повтор позиций заканчивает листание', async () => {
  const market = vi.fn(async (q: MarketQuery) =>
    q.page === 1 ? [row('ozon', '1'), row('ozon', '2')] : [row('ozon', '2'), row('ozon', '1')],
  );
  const read = vi.fn(async (url: string) => card(url));
  const open = webSearch({ market, read });
  const session = open(control, () => true);
  const first = await session.search(base);
  const continuation = first.round!.product!.pages[0]!.next!;
  expect(continuation).toBeTruthy();
  for (const input of [
    { ...base, query: 'A50' },
    { ...base, marketplace: 'avito' as const },
    { ...base, budget: 900 },
    { ...base, city: 'Тверь' },
  ])
    expect((await session.search({ ...input, continuation })).status).toBe('denied');
  expect((await open(control, () => true).search({ ...base, continuation })).status).toBe('denied');
  const second = await session.search({ ...base, continuation });
  expect(second.round?.product?.pages).toEqual([{ state: 'repeated', marketplace: 'ozon' }]);
  expect(market).toHaveBeenCalledTimes(2);
  expect(read).toHaveBeenCalledTimes(2);
});
test('магазины независимы, общий отказ доступа и отмена скрывают уже прочитанное', async () => {
  let allowed = true;
  const market = vi.fn(async (q: MarketQuery) =>
    q.marketplace === 'ozon'
      ? [row('ozon', '1')]
      : q.marketplace === 'avito'
        ? ('timeout' as const)
        : [],
  );
  const session = webSearch({ market, read: async (url) => card(url) })(control, () => allowed);
  expect((await session.search({ ...base, marketplace: 'wrong' as Marketplace })).status).toBe(
    'denied',
  );
  expect(market).not.toHaveBeenCalled();
  const first = await session.search({ kind: 'product', query: base.query });
  expect(first.status).toBe('partial');
  expect(first.found).toHaveLength(1);
  expect(market).toHaveBeenCalledTimes(4);
  allowed = false;
  expect((await session.search(base)).status).toBe('cancelled');
  expect(market).toHaveBeenCalledTimes(4);
});

test('продолжение сравнения сохраняет исходную комплектацию даже при кратком запросе', async () => {
  const session = webSearch({
    market: async (q: MarketQuery) => [row('ozon', String(q.page))],
    read: async (url) =>
      card(url, url.endsWith('/product/1/') ? 'Galaxy A56 8/256' : 'Galaxy A56 8/128'),
  })(control, () => true);
  const first = await session.search(base, undefined, [
    { title: 'Galaxy A56 8/256', variant: '8/256' },
  ]);
  const continuation = first.round!.product!.pages[0]!.next!;
  expect(first.found).toHaveLength(1);
  expect((await session.search({ ...base, continuation })).found).toHaveLength(0);
});
