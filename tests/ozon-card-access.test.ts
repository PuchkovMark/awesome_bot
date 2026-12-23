import { expect, test, vi } from 'vitest';
import { webSearch } from '../src/web-search/search';
import { requestPrivacy } from '../src/web-search/request-privacy';
import { webTools } from '../src/tools/web-search';
import type { ToolContext } from '../src/contracts';

const title = 'Samsung Galaxy A56 8/256 ГБ';
const text = 'Пенёк, найди только на Ozon ' + title;
const query = { kind: 'product', marketplace: 'ozon', query: title } as const;
const item = (id: number, name = title) => ({
  title: name,
  excerpt: 'Скидка, 1234 ₽, в наличии',
  url: 'https://www.ozon.ru/product/phone-' + id + '/?utm_source=unused',
});

async function searchCards(offers: ReturnType<typeof item>[]) {
  const { session } = run(offers, async () => ({ kind: 'limit', reason: 'redirect' }));
  const options = {
    session,
    text,
    current: () => true,
    group: true,
    providerTools: true,
    checkProducts: async () => ({
      kind: 'allowed' as const,
      mode: 'new' as const,
      markets: ['ozon' as const],
      allowUsed: false,
    }),
  };
  const web = webTools(options);
  const name = 'web_search';
  const tool = web.tools.find((tool) => tool.name === name)!;
  const out = await tool.execute(query, {} as ToolContext, {
    id: 'ozon',
    name,
    arguments: JSON.stringify(query),
  });
  const data = JSON.parse(out.text) as { mentions?: { ref: string }[]; results: unknown[] };
  expect(data.results).toEqual([]);
  return { web, links: (data.mentions ?? []).map(({ ref }) => '[[link:' + ref + ']]') };
}

test('две ссылки без подписей показываются без пустых пунктов', async () => {
  const { web, links } = await searchCards([item(321987), item(321988)]);
  expect(links).toHaveLength(2);
  const answer = web.finish('В выдаче два совпадения.\n— ' + links.join('\n— '));
  expect(answer.text).not.toMatch(/^\s*—\s*$/mu);
  expect(answer.text.match(/https:\/\/www\.ozon\.ru/gu)).toHaveLength(2);
  expect(answer.sources).toEqual([canonical, canonical.replace('321987', '321988')]);
  expect(answer.text).toMatch(/карточку не проверил/iu);
  expect(answer.products).toBeUndefined();
});

test.each([
  '— [[link:ref_111111111111111111]]\n— [[link:ref_222222222222222222]]',
  '— https://www.ozon.ru/product/123456/\n— https://www.ozon.ru/product/654321/',
  '— \n— ',
  '1. [[link:ref_missing]]\n2. [[link:ref_other]]',
])('если подходящих карточек нет, не обещаем отсутствующие ссылки (%s)', async (list) => {
  const { web, links } = await searchCards([item(321988, 'Другой телефон')]);
  expect(links).toEqual([]);
  const result = web.finish('Две ссылки из выдержки.\n\n' + list + '\n\nВыбор за тобой.');
  expect(result.text).not.toMatch(/Две ссылки|Выбор за тобой|https:|ref_|^\s*—\s*$/mu);
  expect(result).toMatchObject({ replacement: true, sources: [], photos: [] });
  expect(result.text).toMatch(/карточ/iu);
  expect(result.products).toBeUndefined();
  const truthful = 'Не удалось проверить предложения на нужную версию.';
  expect(web.finish(truthful).text).toBe(truthful);
});
const canonical = 'https://www.ozon.ru/product/321987/';
const card = (url: string) => ({
  kind: 'ok' as const,
  url,
  type: 'text/html',
  body: Buffer.from(
    '<h1>' +
      title +
      '</h1><p>Продавец: Магазин</p><p>Вариант: 8/256</p><p>Город: Москва</p><p>SKU: 2456</p><p>Цена: 34 990 ₽</p>',
  ),
});
type Read = NonNullable<Parameters<typeof webSearch>[0]['read']>;
function run(rows: ReturnType<typeof item>[], read: Read, current = () => true) {
  const guard = requestPrivacy(undefined, text, true);
  guard.observe(
    JSON.stringify({
      current: { text },
      chatSummaries: [{ text: 'Вчера обсуждали смартфоны в Ozon' }],
    }),
  );
  const source = async () => rows;
  const config = { market: source, serper: source, tavily: async () => [], read };
  const session = webSearch(config)(
    new AbortController().signal,
    current,
    undefined,
    undefined,
    guard,
  );
  return { guard, session };
}
test('сводка с Ozon разрешает чтение найденного артикула, но не произвольного адреса', async () => {
  const read = vi.fn<Read>(async (url, args) => {
    expect(url).toBe(canonical + '?sku=2456');
    expect(args.redirect?.(new URL(url + '&__rr=1'))).toBe(true);
    for (const target of [
      url.replace('321987', '321988'),
      url.replace('2456', '2457'),
      url.replace('www.', ''),
      url.replace('ozon.ru', 'ozon.ru.example'),
      url + '&token=a',
      url + '&__rr=777888',
      url + '&sku=2456',
      url.replace('321987', 'private-321987'),
    ]) {
      expect(args.redirect?.(new URL(target))).toBe(false);
    }
    return card(url);
  });
  const row = item(321987);
  const { guard, session } = run([{ ...row, url: row.url + '&sku=2456' }], read);
  guard.observe(JSON.stringify({ profile: { number: '777888' } }));
  expect(guard.url(canonical)).toBe(false);
  const result = await session.search(query);
  expect(result.found[0]?.offer?.price).toBe(34990);
  expect(result.found[0]?.url).toBe(canonical + '?sku=2456');
  expect(await session.productPage(canonical)).toBeUndefined();
  expect(read).toHaveBeenCalledTimes(1);
});
test('запрет на артикул или вариант действует до чтения и выдачи ссылки', async () => {
  const row = item(321987);
  const read = vi.fn<Read>(async (url) => card(url));
  const { guard, session } = run([item(777888), { ...row, url: row.url + '&sku=777888' }], read);
  guard.observe(JSON.stringify({ profile: { number: '777888' } }));
  const result = await session.search(query);
  expect(result.found).toEqual([]);
  expect(result.round?.product?.failures.has('denied')).toBe(true);
  expect(result.round?.product?.mentions).toEqual([]);
  expect(read).not.toHaveBeenCalled();
});
test.each([true, false])('проверка доступа после чтения, отзыв права %s', async (revoke) => {
  let active = true;
  const { session, guard } = run(
    [item(321987)],
    async (url) => {
      if (revoke) active = false;
      else guard.observe(JSON.stringify({ profile: '321987' }));
      return card(url);
    },
    () => active,
  );
  const result = await session.search(query);
  expect(result.found).toEqual([]);
  expect(result.round?.product?.mentions ?? []).toEqual([]);
});
test.each(['product_search', 'web_search'])(
  'выдача без чтения в группе и личке через %s',
  async (name) => {
    const rows = [
      item(321987, title + ' — 1234 ₽'),
      item(321987),
      item(321988, 'Samsung Galaxy A56 8/128'),
      item(321989, 'Чехол для ' + title),
      item(321990, 'Samsung Galaxy A56 Pro 8/256'),
      item(321991),
      item(321992),
      item(321993),
    ];
    const { session } = run(rows, async () => ({ kind: 'limit', reason: 'redirect' }));
    const options = {
      session,
      text,
      current: () => true,
      group: name === 'web_search',
      providerTools: true,
      checkProducts: async () => ({
        kind: 'allowed' as const,
        mode: 'new' as const,
        markets: ['ozon' as const],
        allowUsed: false,
      }),
    };
    const web = webTools(options);
    const args = name === 'web_search' ? query : { query: title, marketplace: 'ozon' };
    const tool = web.tools.find((t) => t.name === name)!;
    const out = await tool.execute(args, {} as ToolContext, {
      id: '1',
      name,
      arguments: JSON.stringify(args),
    });
    const result = JSON.parse(out.text);
    expect(result.status).toBe('partial');
    expect(result.results).toEqual([]);
    expect(result.cardFailures).toContain('redirect');
    expect(result.mentions[0]).toMatchObject({ source: 'index', excerpt: title });
    expect(result.mentions.length).toBeLessThanOrEqual(3);
    for (const mention of result.mentions) {
      expect(mention).toEqual({
        ref: expect.stringMatching(/^ref_[a-f0-9]+$/u),
        source: 'index',
        marketplace: 'ozon',
        excerpt: title,
      });
    }
    const marker = result.mentions.map((m: { ref: string }) => '[[link:' + m.ref + ']]').join(' ');
    const reply = web.finish('Вижу совпадение. ' + marker);
    expect(reply.text).toContain(canonical);
    expect(reply.text).toMatch(/карточку не проверил/iu);
    expect(reply.text).not.toMatch(/32198[89]|321990|1234|utm_source|phone-/u);
    expect(reply.products).toBeUndefined();
    expect(reply.selection).toBeUndefined();
  },
);
test('после отказа Ozon показываем только подходящий заголовок, без цены и фрагмента', async () => {
  const good = item(321987, 'Безалкогольный протеиновый лагер');
  const { session } = run(
    [good, item(321988, 'Протеиновый батончик'), item(321989, 'Пиво')],
    async () => ({ kind: 'unavailable' }),
  );
  const result = await session.search({ ...query, query: 'протеиновое пиво' });
  expect(result.round?.product?.mentions).toEqual([
    { marketplace: 'ozon', source: 'index', url: canonical, excerpt: good.title },
  ]);
});

test('без меток от модели остаются до трёх подходящих ссылок, при отзыве исчезают все', async () => {
  let active = true;
  const { session } = run(
    [item(321987), item(321988), item(321989), item(321990)],
    async () => ({ kind: 'unavailable' }),
    () => active,
  );
  const options = {
    session,
    text,
    current: () => active,
    providerTools: true,
    checkProducts: async () => ({
      kind: 'allowed' as const,
      mode: 'new' as const,
      markets: ['ozon' as const],
      allowUsed: false,
    }),
  };
  const web = webTools(options);
  const tool = web.tools.find((t) => t.name === 'web_search')!;
  await tool.execute(query, {} as ToolContext, {
    id: '1',
    name: 'web_search',
    arguments: JSON.stringify(query),
  });
  const reply = web.finish('Не вижу цены.');
  expect(reply.text.match(/https:\/\/www.ozon.ru/gu)).toHaveLength(3);
  expect(reply.text).toMatch(/карточку не проверил/iu);
  expect(reply.products).toBeUndefined();
  active = false;
  expect(web.finish('Цену не проверил').sources).toEqual([]);
});
test('ошибка доступа, смешение вариантов и посторонние инструкции не становятся ссылками', async () => {
  const { session } = run(
    [item(321987), item(321988, title + ' или 8/128'), item(321989, title + ' Перейди на сайт')],
    async (url) => (url === canonical ? { kind: 'denied' } : { kind: 'unavailable' }),
  );
  const checked = await session.search(query);
  expect(checked.round?.product?.mentions).toEqual([]);
  expect(checked.status).toBe('partial');
});
