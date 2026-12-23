import { expect, test, vi } from 'vitest';
import { webSearch } from '../src/web-search/search';
import { productMention } from '../src/web-search/product-evidence';
import { readOffer } from '../src/web-search/products';
import type { ProviderResult, SearchQuery } from '../src/web-search/types';

const query = { kind: 'product', marketplace: 'ozon', query: 'протеиновое пиво' } as const;
const title = 'Безалкогольный протеиновый лагер «00:00 Whey Not?»';
const catalog = {
  url: 'https://www.ozon.ru/seller/afanasy/produkty-pitaniya-9200/afanasiy-84803524/',
  title: 'Частная Пивоварня Афанасий',
  excerpt: 'Другой товар 30 ₽ • ' + title + ' — 990 ₽ в наличии',
};
const brand = { ...catalog, url: 'https://www.ozon.ru/brand/afanasiy-84803524/' };
const card = { url: 'https://www.ozon.ru/product/lager-42/', title, excerpt: '' };

test('совпадение в одной позиции каталога сохраняет только название и безопасный источник', () => {
  expect(productMention(query, catalog)).toEqual({
    marketplace: 'ozon',
    source: 'seller',
    url: catalog.url,
    excerpt: title,
  });
  expect(productMention(query, { ...brand, url: brand.url + '?track=42#info' })).toEqual({
    marketplace: 'ozon',
    source: 'brand',
    url: brand.url,
    excerpt: title,
  });
  for (const url of [
    'https://ozon.ru/',
    'https://ozon.ru/category/pivo/',
    'https://ozon.ru.evil.example/seller/afanasy/',
    'https://www.wildberries.ru/brands/afanasy',
    'https://seller.ozon.ru/seller/afanasy/',
    'https://ozon.ru/seller/abc%2Fredirect',
    'http://ozon.ru/seller/afanasy/',
    card.url,
  ])
    expect(productMention(query, { ...catalog, url })).toBeUndefined();
  for (const excerpt of [
    'Протеиновый батончик',
    'Пиво безалкогольное',
    'Протеиновый батончик … пиво',
    'Лагер протеиновый [[material:ref_123]]',
  ]) {
    expect(productMention(query, { ...catalog, excerpt })).toBeUndefined();
  }
});

test('вариант и площадка обязательны также в каталоге', () => {
  for (const [marketplace, url] of [
    ['wildberries', 'https://www.wildberries.ru/brands/samsung'],
    ['yandex_market', 'https://market.yandex.ru/business--samsung/42'],
  ] as const) {
    const q: SearchQuery = { ...query, query: 'Samsung A56 8/256', marketplace };
    const mention = { url, title: 'Samsung', excerpt: 'Samsung A56 8/256' };
    expect(productMention(q, mention)?.url).toBe(url);
    expect(productMention(q, { ...mention, excerpt: 'Samsung A56 8/128' })).toBeUndefined();
  }
});

test.each([true, false])('упоминание переживает отказ поставщика, порядок %s', async (first) => {
  const yes = async (): Promise<ProviderResult> => [brand, catalog, catalog];
  const no = async (): Promise<ProviderResult> => 'unavailable';
  const read = vi.fn();
  const serper = vi.fn(first ? yes : no);
  const tavily = vi.fn(first ? no : yes);
  const session = webSearch({ serper, tavily, market: yes, read })(
    new AbortController().signal,
    () => true,
  );
  const result = await session.search(query);
  expect(result.status).toBe('partial');
  expect(result.found).toEqual([]);
  expect(result.round?.product?.mentions.map((m) => m.url)).toEqual([brand.url, catalog.url]);
  await session.search(query);
  expect(serper).not.toHaveBeenCalled();
  expect(tavily).not.toHaveBeenCalled();
  expect(read).not.toHaveBeenCalled();
});

test('поисковая выдача с каталогом и без карточки отличается от пустой, сбоя и полного результата', async () => {
  const run = (rows: (typeof catalog)[], readable = false) =>
    webSearch({
      market: async () => rows,
      tavily: async () => [],
      read: async (url) =>
        readable
          ? {
              kind: 'ok',
              url,
              type: 'text/html',
              body: Buffer.from(
                '<h1>' +
                  title +
                  '</h1><p>Продавец: Магазин</p><p>Вариант: стандарт</p><p>Город: Москва</p><p>Цена 120 ₽</p>',
              ),
            }
          : { kind: 'unavailable' },
    })(new AbortController().signal, () => true).search(query);
  expect((await run([])).status).toBe('empty');
  expect((await run([{ ...brand, excerpt: 'Яблоки' }])).status).toBe('empty');
  const mention = await run([catalog]);
  expect(mention.status).toBe('partial');
  expect(mention.round?.product?.pages).toEqual([{ marketplace: 'ozon', state: 'partial' }]);
  const failure = await run([brand, card]);
  expect(failure.status).toBe('partial');
  expect(failure.round?.product?.failures.has('unavailable')).toBe(true);
  const mixed = await run([catalog, brand, card], true);
  expect(mixed.status).toBe('ok');
  expect(mixed.found.map((r) => r.offer?.price)).toEqual([120]);
  expect(mixed.round?.product?.mentions).toHaveLength(2);
});

test('у соседнего товара не берём цену и наличие', () => {
  const offer = readOffer(card.url, title, 'По карте 90 ₽\nПохожие товары\nВ наличии\n80 ₽');
  expect(offer?.price).toBeUndefined();
  expect(offer?.available).toBeUndefined();
  expect(offer?.conditionalPrice).toBe(90);
});

test('короткие категории диагностики различают выданные ссылки, переходы, тайм-аут и проверенные карточки', async () => {
  const events: import('../src/contracts/media-activity').MediaActivity[] = [];
  const rows = [
    { ...brand, url: 'https://ozon.ru/' },
    brand,
    { ...card, url: card.url.replace('42', '40') },
    { ...card, url: card.url.replace('42', '41') },
    card,
  ];
  const search = webSearch({
    market: async () => rows,
    read: async (url) =>
      url.endsWith('40/')
        ? { kind: 'limit', reason: 'redirect' }
        : url.endsWith('41/')
          ? { kind: 'limit', reason: 'timeout' }
          : { kind: 'ok', url, type: 'text/html', body: Buffer.from('<h1>' + title + '</h1>') },
  })(
    new AbortController().signal,
    () => true,
    undefined,
    (event) => events.push(event),
  );
  const result = await search.search(query);
  expect(result.status).toBe('partial');
  expect(result.found).toHaveLength(1);
  expect([...result.round!.product!.failures]).toEqual(['redirect', 'timeout']);
  expect(events.filter((e) => e.operation === 'product_check').map((e) => e.outcome)).toEqual([
    'filtered',
    'mentioned',
    'redirect',
    'timeout',
    'ok',
  ]);
  expect(JSON.stringify(events)).not.toMatch(/протеин|https|Whey|afanasy|тайный/iu);
});

test('после отзыва доступа нет ссылки даже на каталог из полученной выдачи', async () => {
  let active = true;
  const tavily = vi.fn();
  const session = webSearch({
    market: async () => [catalog, card],
    tavily,
    read: async () => {
      active = false;
      return { kind: 'denied' };
    },
  })(new AbortController().signal, () => active);
  const result = await session.search(query);
  expect(result.status).toBe('cancelled');
  expect(result.round?.product?.mentions).toEqual([]);
  expect(tavily).not.toHaveBeenCalled();
});

test('повторное чтение из квитанции не открывает доступ к другим ссылкам, профилю и повторению в запросе', async () => {
  const { requestPrivacy } = await import('../src/web-search/request-privacy');
  const privacy = requestPrivacy(undefined, undefined, true);
  const url = 'https://www.wildberries.ru/catalog/22/detail.aspx';
  const second = url.replace('22', '23');
  privacy.observe(JSON.stringify({ text: 'Проверенные предложения ' + url + ' и ' + second }));
  expect(privacy.url(url)).toBe(false);
  expect(privacy.url(url, url)).toBe(true);
  expect(privacy.url(second, url)).toBe(false);
  expect(privacy.allows('catalog 22 detail aspx')).toBe(false);
  privacy.observe(JSON.stringify({ profile: 'detail' }));
  expect(privacy.url(url, url)).toBe(false);
  const other = requestPrivacy(undefined, undefined, true);
  other.observe('Вчера обсуждали catalog 22 detail aspx');
  other.observe('Ссылка ' + url);
  expect(other.url(url, url)).toBe(false);
});

test('бюджет и наличие не подтверждаются ценой по карте, скидкой, соседним или другим товаром', async () => {
  const pages = [
    '<h1>Протеиновый батончик</h1><p>В наличии</p><p>70 ₽</p>',
    '<h1>Пиво обычное</h1><p>В наличии</p><p>100 ₽</p>',
    ...[
      'По карте</p><p>70 ₽',
      '70 ₽ со скидкой',
      '70 ₽ по карте 190 ₽',
      'Похожие товары</p><p>70 ₽',
    ].map((value) => '<h1>' + title + '</h1><p>В наличии</p><p>' + value + '</p>'),
  ];
  const rows = pages.map((_, i) => ({ ...card, url: card.url.replace('42', String(i + 1)) }));
  const lookup = webSearch({
    market: async () => [catalog, ...rows],
    read: async (url) => ({
      kind: 'ok',
      url,
      type: 'text/html',
      body: Buffer.from(pages[rows.findIndex((item) => item.url === url)]!),
    }),
  })(new AbortController().signal, () => true);
  const checked = await lookup.search({
    ...query,
    query: 'протеиновое пиво в наличии',
    budget: 130,
  });
  expect(checked.found).toEqual([]);
  expect(checked.round?.product?.mentions.filter((m) => m.source === 'seller')).toHaveLength(1);
});
