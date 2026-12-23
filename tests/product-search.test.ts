import { permit, productClient } from './helpers/product-check';
import { test, expect, vi } from 'vitest';
import { webSearch } from '../src/web-search/search';
import { readOffer, selectProducts, productLink } from '../src/web-search/products';
import type { SearchQuery } from '../src/web-search/types';
import { fixture } from './helpers/application-response-fixture';
import { searchTurn } from './helpers/search-turn';
import { searchTools } from './helpers/search-tools';

const query = 'Samsung Galaxy A56 8/256 до 30 000 ₽ без карты';
const cards = [
  ['Чехол для Samsung Galaxy A56 8/256', '599 ₽'],
  ['Samsung Galaxy A56 8/128', '27 990 ₽'],
  ['Samsung Galaxy A56 8/256', '32 990 ₽; по карте 28 990 ₽'],
  ['Samsung Galaxy A56 8/256', '29 990 ₽'],
].map(([title, price], i) => ({
  url: 'https://ozon.ru/product/' + (i + 1) + '/',
  title: title!,
  excerpt: price!,
}));
function orders<T>(items: T[]): T[][] {
  if (!items.length) return [[]];
  return items.flatMap((item, i) =>
    orders(items.filter((_, index) => index !== i)).map((order) => [item, ...order]),
  );
}
test('подходящий Galaxy A56 виден до первого ответа во всех 24 порядках и не заменяется другим', async () => {
  const variations = orders(cards);
  expect(variations).toHaveLength(24);
  for (const order of [...variations, cards.slice(0, 3)]) {
    const session = webSearch({
      market: async () => order,
      read: async (url) => {
        const card = order.find((c) => c.url === url)!;
        return {
          kind: 'ok',
          url,
          type: 'text/html',
          body: Buffer.from(
            '<h1>' +
              card.title +
              '</h1><p>Продавец: Магазин</p><p>Вариант: стандарт</p><p>Город: Москва</p><p>' +
              card.excerpt +
              '</p>',
          ),
        };
      },
    })(new AbortController().signal, () => true);
    const f = await searchTools({
      checkProducts: permit(),
      session,
      current: () => true,
      text: query,
      providerTools: true,
    });
    try {
      const first = await f.call('product_search', { query, marketplace: 'ozon' });
      const legacy = await f.call('web_search', { query, kind: 'product', marketplace: 'ozon' });
      expect(legacy.results.length).toBe(first.results.length);
      if (order.length === 3) {
        expect(first.results).toEqual([]);
        expect(first.status).toBe('empty');
        expect(f.finish('Нет совпадения https://ozon.ru/product/99/').text).toBe('Нет совпадения');
      } else {
        expect(first.results.map((i: { offer: { price: number } }) => i.offer.price)).toEqual([
          29990,
        ]);
        const reply = f.finish('Телефон за 29 990 ₽ [[material:' + first.results[0].ref + ']]');
        expect(reply.text).toBe('Телефон за 29 990 ₽ ' + cards[3]!.url);
        expect(reply.products?.items.map((item) => item.url)).toEqual([cards[3]!.url]);
      }
    } finally {
      await f.close();
    }
  }
}, 30000);
test('ограничения цены, склада и комплектации действуют до ранжирования', () => {
  const offer = readOffer(cards[2]!.url, cards[2]!.title, cards[2]!.excerpt)!;
  expect(offer).toMatchObject({ price: 32990, conditionalPrice: 28990, payment: 'карта' });
  const wallet = readOffer(offer.url, offer.title, 'Цена с кошельком 25 000 ₽')!;
  expect(wallet.price).toBeUndefined();
  expect(
    selectProducts(query, [
      wallet,
      offer,
      { ...offer, price: 28000, available: false },
      { ...offer, price: 28000, condition: 'б/у' },
    ]),
  ).toEqual([]);
  expect(productLink('https://ozon.ru.example/product/123/')).toBeUndefined();
  expect(productLink('https://market.yandex.ru/search?query=x')).toBeUndefined();
});
test('отказ одного магазина не стирает подтверждённый вариант и не разрешает подмену', async () => {
  const url = 'https://market.yandex.ru/product--phone/3234';
  const search = vi.fn(async (q: SearchQuery) =>
    q.marketplace === 'ozon'
      ? ('quota' as const)
      : q.marketplace === 'wildberries'
        ? []
        : [{ url, title: 'Samsung Galaxy A56 8/256', excerpt: '' }],
  );
  const setup = webSearch({
    market: search,
    read: async () => ({
      kind: 'ok',
      url,
      type: 'text/html',
      body: Buffer.from(
        '<h1>Samsung Galaxy A56 8/256</h1><p>Продавец: Магазин</p><p>Вариант: стандарт</p><p>SKU: 42</p><p>Номер предложения: 12</p><p>29 000 ₽</p><p>Город: Тула</p>',
      ),
    }),
  });
  for (const text of [query, 'Только на Озоне']) {
    const f = await searchTools({
      checkProducts: permit(text === query ? 'all' : ['ozon']),
      text,
      current: () => true,
      session: setup(new AbortController().signal, () => true),
    });
    try {
      search.mockClear();
      const out = await f.call('product_compare', { query, city: 'Тула' });
      if (text === query) {
        expect(out.status).toBe('partial');
        expect(out.missing).toEqual(['ozon:unavailable', 'wildberries:empty', 'avito:empty']);
        expect(out.results[0].offer).toMatchObject({
          marketplace: 'yandex_market',
          price: 29000,
          city: 'Тула',
        });
        const detail = await f.call('product_details', { target: out.results[0].ref });
        expect(detail.results[0].offer.price).toBe(29000);
        expect(
          (await f.call('product_reviews', { target: out.results[0].ref })).results[0].excerpt,
        ).toContain('unavailable');
      } else {
        expect(search).toHaveBeenCalledTimes(1);
        expect(out.results).toEqual([]);
      }
      expect((await f.call('product_details', { target: 'ref_000000000000000000' })).status).toBe(
        'denied',
      );
    } finally {
      await f.close();
    }
  }
});

test('сравнение по публичному адресу сохраняет модель и игнорирует отличающуюся комплектацию', async () => {
  const original = 'https://ozon.ru/product/mobile-4321/';
  const wb = 'https://www.wildberries.ru/catalog/52345/detail.aspx';
  const market = 'https://market.yandex.ru/card/phone/23456';
  const pages = new Map([
    [original, 'Samsung Galaxy A56 8/256'],
    ['https://ozon.ru/product/4321/', 'Samsung Galaxy A56 8/256'],
    [wb, 'Samsung Galaxy A56 8/256'],
    [market, 'Samsung Galaxy A56 8/128'],
  ]);
  const search = vi.fn(async (q: SearchQuery) => [
    {
      url: q.marketplace === 'wildberries' ? wb : q.marketplace === 'ozon' ? original : market,
      title: 'Подсказка поиска',
      excerpt: '',
    },
  ]);
  const service = webSearch({
    market: search,
    read: async (url) => ({
      kind: 'ok',
      url,
      type: 'text/html',
      body: Buffer.from(
        '<h1>' +
          pages.get(url) +
          '</h1><p>Продавец: Магазин</p><p>Вариант: стандарт</p><p>Город: Москва</p><p>29 000 ₽</p>',
      ),
    }),
  });
  const f = await searchTools({
    checkProducts: permit(),
    text: 'Найди такой же на других площадках ' + original,
    session: service(new AbortController().signal, () => true),
    current: () => true,
  });
  try {
    const answer = await f.call('product_compare', { target: original });
    expect(
      answer.results.map((r: { offer: { marketplace: string } }) => r.offer.marketplace),
    ).toEqual(['ozon', 'wildberries']);
    expect(answer.missing).toEqual(['yandex_market:no_match', 'avito:empty']);
    expect(search.mock.calls.map(([q]) => q.query)).toEqual(Array(4).fill(pages.get(original)));
  } finally {
    await f.close();
  }
});
test('модель не может ослабить условия карточки и выбрать другую позицию вместо второй', async () => {
  const search = vi.fn(async () => cards.slice(1, 2));
  const f = await searchTools({
    checkProducts: permit(),
    text: query,
    current: () => true,
    session: webSearch({
      market: search,
      read: async (url) => ({
        kind: 'ok',
        url,
        type: 'text/html',
        body: Buffer.from(
          '<h1>Samsung Galaxy A56 8/128</h1><p>Продавец: Магазин</p><p>Вариант: стандарт</p><p>Город: Москва</p><p>17 000 ₽</p>',
        ),
      }),
    })(new AbortController().signal, () => true),
  });
  try {
    const result = await f.call('product_search', { query: 'Samsung', budget: 65000 });
    expect(result.status).toBe('clarify');
    expect(search).not.toHaveBeenCalled();
    const verified = await f.call('product_search', { query: 'Samsung', budget: 30000 });
    expect(verified.results).toEqual([]);
    expect(search).toHaveBeenCalledWith(
      expect.objectContaining({ budget: 30000, query: expect.stringContaining('8/256') }),
      expect.any(AbortSignal),
    );
  } finally {
    await f.close();
  }
  const read = vi.fn(async () => ({ kind: 'unavailable' as const }));
  const active = await searchTools({
    checkProducts: async () => ({ kind: 'clarify' }),
    text: 'А второй?',
    current: () => true,
    previous: () => ({ kind: 'ambiguous' }),
    session: webSearch({ market: search, read })(new AbortController().signal, () => true),
  });
  try {
    for (const position of [1, 2])
      expect(await active.call('product_details', { position })).toEqual({ status: 'clarify' });
    expect(read).not.toHaveBeenCalled();
  } finally {
    await active.close();
  }
});
test('недоступная карточка не выдаётся за отсутствие товара', async () => {
  const service = webSearch({
    market: async () => cards,
    read: async () => ({ kind: 'unavailable' }),
  });
  const result = await service(new AbortController().signal, () => true).search({
    kind: 'product',
    query,
  });
  expect(result.status).toBe('partial');
  expect(result.found).toHaveLength(0);
  expect(result.round?.product?.failures.has('unavailable')).toBe(true);
});

test('сравнение по ссылке сверяет отдельные поля варианта и состояния до выбора трёх предложений', async () => {
  const original = 'https://ozon.ru/product/phone-12/';
  const rows = [1, 2, 3, 4].map((id) => ({
    url: 'https://www.wildberries.ru/catalog/' + id + '/detail.aspx',
    title: 'Galaxy A56',
    excerpt: '',
  }));
  const provider = vi.fn(async (_query: SearchQuery) => rows);
  const f = await searchTools({
    checkProducts: permit(['ozon', 'wildberries']),
    text: 'Сравни с той же моделью на ВБ ' + original,
    current: () => true,
    session: webSearch({
      market: provider,
      read: async (url) => {
        const full = url === original || url === rows[3]!.url;
        return {
          kind: 'ok',
          url,
          type: 'text/html',
          body: Buffer.from(
            '<h1>Galaxy A56</h1><p>Продавец: Магазин</p><p>Город: Москва</p><p>Память: ' +
              (full ? '8/256' : '8/128') +
              '</p><p>Состояние: новый</p><p>' +
              (full ? '29 990' : '25 000') +
              ' ₽</p>',
          ),
        };
      },
    })(new AbortController().signal, () => true),
  });
  try {
    const result = await f.call('product_compare', {
      target: original,
      marketplace: 'wildberries',
    });
    expect(
      result.results.map((item: { offer: { variant: string } }) => item.offer.variant),
    ).toEqual(['8/256']);
    expect(provider).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(provider.mock.calls)).not.toContain(original);
  } finally {
    await f.close();
  }
});

test.each([...orders(cards), cards.slice(0, 3)].map((candidates) => ({ candidates })))(
  'подбор доставлен в тестовый VK, перестановка %#',
  async ({ candidates }) => {
    const provider = vi.fn(async () => candidates);
    const app = await fixture({
      taskChoiceClient: productClient({}),
      webSearch: webSearch({
        market: provider,
        read: async (url) => {
          const item = candidates.find((card) => card.url === url)!;
          return {
            kind: 'ok',
            url,
            type: 'text/html',
            body: Buffer.from(
              '<h1>' +
                item.title +
                '</h1><p>Продавец: Магазин</p><p>Вариант: стандарт</p><p>Город: Москва</p><p>' +
                item.excerpt +
                '</p>',
            ),
          };
        },
      }),
    });
    try {
      const result = await searchTurn(app, query, 'product_search', { query }, (data) =>
        data.results.length
          ? data.results
              .map(
                (r: { title: string; offer: { price: number }; ref: string }) =>
                  r.title + ' за ' + r.offer.price + ' ₽ [[material:' + r.ref + ']]',
              )
              .join('\n')
          : 'Подходящую комплектацию подтвердить не удалось.',
      );
      expect(result.sent.text).toBe(
        candidates.length === 4
          ? 'Samsung Galaxy A56 8/256 за 29990 ₽ ' + cards[3]!.url
          : 'Подходящую комплектацию подтвердить не удалось.',
      );
      expect(provider).toHaveBeenCalledTimes(4);
    } finally {
      await app.close();
    }
  },
  20000,
);
