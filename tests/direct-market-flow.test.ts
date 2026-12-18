import { expect, test, vi } from 'vitest';
import { webTools } from '../src/tools/web-search';
import type { ToolContext } from '../src/contracts';
import { webSearch } from '../src/web-search/search';
import { base, card, control, html, row } from './fixtures/direct-markets';
import type { MarketQuery } from '../src/web-search/marketplaces/types';

function harness(options: Parameters<typeof webSearch>[0], text: string, current = () => true) {
  const session = webSearch(options)(control, current);
  const web = webTools({ session, text, current, group: true, providerTools: true });
  async function call(name: string, args: Record<string, unknown>) {
    const op = web.tools.find((t) => t.name === name)!;
    return JSON.parse(
      (
        await op.execute(args, {} as ToolContext, {
          name,
          id: 'market',
          arguments: JSON.stringify(args),
        })
      ).text,
    );
  }
  return { web, call };
}
test('товарные инструменты без платных поставщиков, прямой номер из просьбы проходит при отказе поиска', async () => {
  const market = vi.fn(async () => 'unavailable' as const);
  const read = vi.fn(async (url: string) => card(url));
  const { web, call } = harness({ market, read }, 'Проверь Ozon 3505990037');
  const names = web.tools.map((t) => t.name);
  expect(names).toContain('product_search');
  for (const name of [
    'tavily_search',
    'tavily_extract',
    'serper_search',
    'tavily_research',
    'open_web_page',
  ])
    expect(names).not.toContain(name);
  expect(web.facts).toBeUndefined();
  for (const [name, args] of [
    ['product_search', { target: '3505990037' }],
    ['product_details', { target: '3505990037' }],
    ['web_search', { kind: 'product', query: '3505990037' }],
  ] as const) {
    const found = await call(name, args);
    expect(found.results[0].offer.productId).toBe('3505990037');
  }
  expect((await call('product_details', { target: '3505990038' })).status).toBe('denied');
  expect(
    (
      await harness({ market, read }, 'Проверь 3505990037').call('product_details', {
        target: '3505990037',
        marketplace: 'ozon',
      })
    ).status,
  ).toBe('clarify');
  expect(read).toHaveBeenCalledTimes(1);
  expect(market).not.toHaveBeenCalled();
});
test('помимо первых карточек можно выбрать следующую и продолжить выдачу по исходным условиям', async () => {
  const market = vi.fn(async (q: MarketQuery) =>
    Array.from({ length: 5 }, (_, i) => row('ozon', String(q.page * 10 + i))),
  );
  const read = vi.fn(async (url: string) =>
    card(url, base.query, '6 415 ₽', '<p>Отзыв 1 (артикул 14): греется</p>'),
  );
  const { call } = harness({ market, read }, 'Только Ozon, бюджет 7000');
  const out = await call('product_search', { query: 'Galaxy A56' });
  expect(out.results).toHaveLength(3);
  const target = out.candidates.find((c: { productId: string }) => c.productId === '14').candidate;
  expect((await call('product_details', { target })).results[0].offer.price).toBe(6415);
  expect(JSON.parse((await call('product_reviews', { target })).results[0].excerpt).count).toBe(1);
  expect(read).toHaveBeenCalledTimes(5);
  expect((await call('product_search', { next: out.pages[0].next, budget: 7500 })).status).toBe(
    'denied',
  );
  const next = await call('product_search', { next: out.pages[0].next });
  expect(next.results[0].offer.productId).toBe('20');
  expect(market).toHaveBeenCalledTimes(2);
});
test('во всём ответе три позиции, Авито отдельно, город и состояние доступны, контакты скрыты', async () => {
  const market = async (q: MarketQuery) =>
    q.marketplace === 'ozon'
      ? [row('ozon', '1'), row('ozon', '2'), row('ozon', '3')]
      : q.marketplace === 'avito'
        ? [row('avito', '12345')]
        : [];
  const read = async (url: string) =>
    url.includes('avito.ru')
      ? html(
          url,
          '<h1>Иван</h1><p>Модель: Galaxy A56</p><p>Город: Москва</p><p>Статус: активно</p><p>Состояние: новый</p><p>Цена 24 000 ₽</p>',
        )
      : card(url);
  const { web, call } = harness({ market, read }, 'Сравни Galaxy A56');
  const out = await call('product_compare', { query: 'Galaxy A56' });
  const reply = web.finish(
    out.results.map((item: { ref: string }) => '[[material:' + item.ref + ']]').join('\n'),
  );
  expect(reply.products?.items.map((i) => i.url)).toEqual([
    row('ozon', '1').url,
    row('ozon', '2').url,
    row('avito', '12345').url,
  ]);
  expect(reply.text).toMatch(/Авито\n3\. Galaxy A56.*Москва.*новый/u);
  expect(reply.text).not.toContain('Иван');
});

test('отзыв доступа до подготовки ответа закрывает текст, ссылки и нумерацию', async () => {
  let allowed = true;
  const { web, call } = harness(
    { market: async () => [row('ozon', '1')], read: async (url) => card(url) },
    'Только Ozon',
    () => allowed,
  );
  const response = await call('product_search', { query: base.query });
  const ref = response.results[0].ref;
  allowed = false;
  expect(web.finish('Цена 29 000 ₽ [[material:' + ref + ']]')).toEqual({
    text: '',
    photos: [],
    sources: [],
  });
});

test('при явном ограничении Ozon сравнение не открывает даже переданную ссылку WB', async () => {
  const market = vi.fn();
  const read = vi.fn();
  const target = row('wildberries', '366125524').url;
  const { call } = harness({ market, read }, 'Ищи только Ozon ' + target);
  expect((await call('product_compare', { target })).status).toBe('denied');
  expect(read).not.toHaveBeenCalled();
  expect(market).not.toHaveBeenCalled();
});
