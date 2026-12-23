import type { CheckProducts } from '../src/tools/products';
import { permit } from './helpers/product-check';
import { expect, test, vi } from 'vitest';
import { photoProductGate } from '../src/web-search/photo-product-query';
import { webTools } from '../src/tools/web-search';
import type { ToolContext } from '../src/contracts';
import { webSearch } from '../src/web-search/search';
import { base, card, control, html, row } from './fixtures/direct-markets';
import type { MarketQuery } from '../src/web-search/marketplaces/types';

function harness(
  options: Parameters<typeof webSearch>[0],
  text: string,
  checkProducts: CheckProducts = permit(),
  current = () => true,
  extra: Pick<Parameters<typeof webTools>[0], 'previous' | 'photoSearch'> = {},
) {
  const session = webSearch(options)(control, current);
  const web = webTools({
    ...extra,
    checkProducts,
    session,
    text,
    current,
    group: true,
    providerTools: true,
  });
  async function call(name: string, args: Record<string, unknown>) {
    const op = (name === 'search_facts' ? web.facts : web.tools.find((t) => t.name === name))!;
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
  const { web, call } = harness({ market, read }, 'Проверь Ozon 3505990037', permit(['ozon']));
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
  const { call } = harness({ market, read }, 'Только Ozon, бюджет 7000', permit(['ozon']));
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
    permit(['ozon']),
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
  const { call } = harness({ market, read }, 'Ищи только Ozon ' + target, permit(['ozon']));
  expect((await call('product_compare', { target })).status).toBe('denied');
  expect(read).not.toHaveBeenCalled();
  expect(market).not.toHaveBeenCalled();
});

test('обычное чтение и переходы учитывают магазин даже для страницы продавца и каталога', async () => {
  const seller = 'https://shop.ozon.ru/seller/samsung-1234/';
  const catalog = 'https://ozon.ru/search/?text=Galaxy';
  const allowed = 'https://www.wildberries.ru/brands/samsung';
  const article = 'https://example.org/guide';
  const reads: string[] = [];
  const redirects: boolean[] = [];
  const check = vi.fn(permit(['wildberries']));
  const { call } = harness(
    {
      market: vi.fn(),
      serper: vi.fn(),
      read: async (url, args) => {
        reads.push(url);
        redirects.push(args.redirect?.(new URL(catalog)) !== false);
        return html(url, '<p>Обзор телефонов Galaxy</p>');
      },
    },
    ['Только WB', article, seller, catalog, allowed].join(' '),
    check,
  );
  const open = (target: string) => call('open_web_page', { target });
  expect((await open(article)).status).toBe('ok');
  expect(check).not.toHaveBeenCalled();
  expect((await open(seller)).status).toBe('denied');
  expect((await open(catalog)).status).toBe('denied');
  expect((await open(allowed)).status).toBe('ok');
  expect(reads).toEqual([article, allowed]);
  expect(redirects).toEqual([false, false]);
});

test('нет подтверждения и неверный выбор площадки не дают обхода по ссылке, номеру или резерву', async () => {
  const market = vi.fn(async () => 'unavailable' as const),
    read = vi.fn(),
    serper = vi.fn();
  const target = row('ozon', '12345').url;
  const text = 'Galaxy A56 12345 везде кроме Ozon ' + target;
  for (const check of [
    permit(['wildberries', 'avito']),
    async () => ({ kind: 'unavailable' }) as const,
    async () => ({ kind: 'clarify' }) as const,
  ]) {
    const { call } = harness({ market, read, serper }, text, check);
    for (const op of ['product_compare', 'product_details', 'product_reviews', 'open_web_page'])
      expect(['denied', 'clarify', 'conditions_unavailable']).toContain(
        (await call(op, { target })).status,
      );
    for (const args of [
      { ...base },
      { kind: 'product', query: target },
      { kind: 'product', query: '12345', marketplace: 'ozon' },
    ])
      expect(['denied', 'clarify', 'conditions_unavailable']).toContain(
        (await call('web_search', args)).status,
      );
  }
  expect(market).not.toHaveBeenCalled();
  expect(read).not.toHaveBeenCalled();
  expect(serper).not.toHaveBeenCalled();
  const { call } = harness({ market, read, serper }, 'только Ozon', permit(['ozon']));
  const unavailable = await call('web_search', { query: base.query, kind: 'product' });
  await call('web_search', { reserve: unavailable.round });
  expect(market).toHaveBeenCalledTimes(1);
  expect(serper).not.toHaveBeenCalled();
});
test.each([false, true])(
  'условие б/у %s задаёт проверка автора для списка и карточки',
  async (allowUsed) => {
    const rows = [row('avito', '123456'), row('avito', '234567')];
    const read = vi.fn(async (url: string) =>
      html(
        url,
        '<h1>Galaxy A56</h1><p>Модель: Galaxy A56</p><p>Город: Москва</p><p>Статус: активно</p><p>Состояние: ' +
          (url.endsWith('123456') ? 'б/у' : 'новый') +
          '</p><p>Цена 24 000 ₽</p>',
      ),
    );
    const market = vi.fn(async () => rows);
    const { call } = harness(
      { read, market },
      'Galaxy A56 ' + (allowUsed ? 'можно с рук' : 'не хочу б/у') + ' ' + rows[0]!.url,
      permit(['avito'], allowUsed),
    );
    const result = await call('product_search', { query: base.query, allowUsed: true });
    const states = result.results.map(
      (item: { offer: { condition: string } }) => item.offer.condition,
    );
    expect(states.sort()).toEqual(allowUsed ? ['новый', 'уценка или б/у'] : ['новый']);
    const direct = await call('product_details', { target: rows[0]!.url, allowUsed: true });
    expect(direct.status).toBe(allowUsed ? 'ok' : 'unavailable');
  },
);

test('перечень, выбор позиции и отзыв разрешения перепроверяются до открытия прежних карточек', async () => {
  const read = vi.fn(async (url: string) => card(url)),
    market = vi.fn(async () => []);
  const previous = () =>
    ({
      kind: 'found',
      ids: [51, 50],
      selection: {
        query: base.query,
        conditions: { markets: 'all', allowUsed: true },
        items: [row('ozon', '124'), { ...row('avito', '654321'), condition: 'уценка или б/у' }],
      },
    }) as const;
  const choose = (position: number) =>
    harness(
      { market, read },
      'Только новые, исключи Ozon',
      async () => ({
        kind: 'allowed',
        mode: 'continue',
        markets: ['avito', 'wildberries'],
        allowUsed: false,
        position,
      }),
      () => true,
      { previous },
    );
  const { call } = choose(2);
  expect((await call('product_reviews', { position: 1 })).status).toBe('clarify');
  expect((await call('product_details', { position: 2 })).status).toBe('clarify');
  expect((await choose(1).call('product_details', { position: 1 })).status).toBe('denied');
  expect(read).not.toHaveBeenCalled();
  expect(market).not.toHaveBeenCalled();
});
test('фото без доступа к Ozon нельзя отправить туда ни напрямую, ни через шаг поиска фактов', async () => {
  const market = vi.fn(async () => []),
    serper = vi.fn(async () => []);
  const { call } = harness({ market, serper }, 'Только WB', permit(['wildberries']), () => true, {
    photoSearch: photoProductGate(async () => true),
  });
  expect(
    (await call('web_search', { kind: 'product', marketplace: 'ozon', query: 'насос' })).status,
  ).toBe('denied');
  expect((await call('search_facts', { category: 'насос', scope: 'ozon' })).status).toBe('denied');
  expect((await call('search_facts', { category: 'насос', scope: 'web' })).status).toBe('denied');
  expect(serper).not.toHaveBeenCalled();
  expect(market).not.toHaveBeenCalled();
  await call('search_facts', { category: 'насос', scope: 'wildberries' });
  expect(market).toHaveBeenCalledTimes(1);
  expect(market).toHaveBeenCalledWith(
    { kind: 'product', marketplace: 'wildberries', query: 'насос', page: 1 },
    expect.any(AbortSignal),
  );
});

test.each([
  'весом до 250 г, цена до 30 000 ₽',
  'с доставкой до 20 декабря за 30 000 ₽',
  'в кредит до 2027 года, цена до 30 000 ₽',
])('условия «%s» не подменяют лимит ни в одном входе и на следующей странице', async (text) => {
  const market = vi.fn(async (q: MarketQuery) => [
    row('ozon', q.page + '1'),
    row('ozon', q.page + '2'),
  ]);
  const read = async (url: string) =>
    card(url, base.query, url.endsWith('1/') ? '29 000 ₽' : '31 000 ₽');
  const { call } = harness({ market, read }, base.query + ' ' + text, permit(['ozon']));
  const list = await call('product_search', { query: base.query, budget: 30000 });
  const web = await call('web_search', base);
  const next = await call('product_search', { next: list.pages[0].next });
  for (const page of [list, web, next]) {
    expect(page.results).toHaveLength(1);
    expect(page.results[0].offer.price).toBe(29000);
  }
  expect(market.mock.calls.map(([q]) => [q.marketplace, q.page, q.budget])).toEqual([
    ['ozon', 1, 30000],
    ['ozon', 2, 30000],
  ]);
});

test('поправка срока, уточнение памяти и изменение суммы сохраняют ограничения площадок', async () => {
  const item = row('ozon', '221');
  const previous = () =>
    ({
      kind: 'found',
      ids: [51],
      selection: {
        items: [{ ...item, variant: '8/256' }],
        query: base.query,
        budget: 30000,
      },
    }) as const;
  const market = vi.fn(async () => [item, row('ozon', '222')]);
  const read = vi.fn(async (url: string) =>
    card(url, item.title, url === item.url ? '29 000 ₽' : '31 000 ₽'),
  );
  function turn(text: string, change: { budget?: number; position?: number } = {}) {
    return harness(
      { market, read },
      text,
      async () => ({
        kind: 'allowed',
        mode: 'continue',
        markets: ['ozon'],
        allowUsed: false,
        ...change,
      }),
      () => true,
      { previous },
    );
  }
  const days = turn('Добавь ещё 2 дня');
  expect((await days.call('product_search', { previous: true, budget: 30002 })).status).toBe(
    'clarify',
  );
  expect(market).not.toHaveBeenCalled();
  expect((await days.call('product_search', { previous: true })).results).toHaveLength(1);
  const memory = turn('Тогда только 8/256 ГБ');
  expect((await memory.call('product_compare', { previous: true })).results).toHaveLength(1);
  expect(market).toHaveBeenLastCalledWith(
    expect.objectContaining({ query: expect.stringContaining('8/256'), budget: 30000 }),
    expect.any(AbortSignal),
  );
  const increased = turn('Увеличь бюджет на пять тысяч', { budget: 35000 });
  expect((await increased.call('web_search', base)).results).toHaveLength(2);
  expect(market).toHaveBeenLastCalledWith(
    expect.objectContaining({ budget: 35000, marketplace: 'ozon' }),
    expect.any(AbortSignal),
  );
  const first = turn('Покажи первый', { position: 1 });
  expect((await first.call('product_details', { position: 1 })).results[0].offer.price).toBe(29000);
  read.mockImplementation(async (url) => card(url, item.title, '31 000 ₽'));
  expect(
    (await turn('Покажи первый', { position: 1 }).call('product_details', { position: 1 })).status,
  ).toBe('empty');
});

test('противоречие с исходным пределом требует вопроса до поиска даже без budget в вызове', async () => {
  const market = vi.fn();
  const { call } = harness({ market }, 'Цена до 30 000 ₽', async () => ({
    kind: 'allowed',
    mode: 'new',
    markets: ['ozon'],
    allowUsed: false,
    budget: 31000,
  }));
  expect((await call('web_search', base)).status).toBe('clarify');
  expect(market).not.toHaveBeenCalled();
});

test.each(['По карте Ozon', 'С кошельком', 'С подпиской'])(
  'условие «%s» после суммы проверяется и в списке, и при открытии по ссылке',
  async (label) => {
    const offer = row('ozon', '413');
    for (const separator of [', ', '</p><p>']) {
      const market = vi.fn(async () => [offer]);
      const read = vi.fn(async (url: string) =>
        card(url, offer.title, 'Цена 29 000 ₽' + separator + label, '<p>Без карты 32 000 ₽</p>'),
      );
      const { call, web } = harness(
        { market, read },
        'Galaxy A56 до 30 000 ₽ без карты ' + offer.url,
        permit(['ozon']),
      );
      const list = await call('product_search', { query: base.query, budget: 30000 });
      const direct = await call('product_details', { target: offer.url });
      for (const result of [list, direct]) {
        expect(result).toMatchObject({ results: [], status: 'empty', selection: 'filtered' });
        expect(result.cardFailures).toBeUndefined();
      }
      expect(read).toHaveBeenCalledOnce();
      const answer = web.finish('Подтверждённой цены в пределах бюджета нет.');
      expect(answer.text).not.toMatch(/29 000|https:/u);
      expect(answer.products).toBeUndefined();
    }
  },
);

test('без денежного ограничения число из срока и цитаты не сужает выдачу', async () => {
  const market = vi.fn(async (q: MarketQuery) => [row(q.marketplace, '725')]);
  const { call } = harness(
    { market, read: async (url) => card(url) },
    'С доставкой до 20 декабря «до 100 ₽»',
    permit(['ozon']),
  );
  expect((await call('product_search', { query: base.query })).results[0].offer.price).toBe(29000);
  expect(market.mock.calls[0]?.[0].budget).toBeUndefined();
});
