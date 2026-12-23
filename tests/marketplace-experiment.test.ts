import { permit } from './helpers/product-check';
import { createHash } from 'node:crypto';
import { expect, test } from 'vitest';
import type { ToolContext } from '../src/contracts/index';
import { webSearch } from '../src/web-search/search';
import { webTools } from '../src/tools/web-search';
import { selectProducts, productLink } from '../src/web-search/products';
import { questions, replay } from './fixtures/search-mcp/marketplace-experiment';
import { experiment } from './fixtures/search-mcp/experimental-mcp';

test('36 запросов, замороженный поиск, новый отбор и повтор ответов compare_prices 3.0.2', () => {
  const cases = questions();
  const archive = replay();
  expect(cases).toHaveLength(36);
  expect(archive).toHaveLength(36);
  let hits = 0,
    oldHits = 0,
    cards = 0,
    overflow = 0;
  for (const [i, { sample, expected, oldCorrect }] of cases.entries()) {
    const { id, query, budget, offers } = sample;
    const row = archive[i]!;
    expect(row.id).toBe(id);
    expect(createHash('sha256').update(JSON.stringify(sample)).digest('hex')).toBe(row.digest);
    // У воспроизведённого ответа каждая позиция ссылается на проверенное исходное предложение.
    expect([...row.order].sort((a, b) => a - b)).toEqual(offers.map((_, index) => index));
    const received = row.order.map((n) => offers[n]!);
    const exact = offers.filter((o) => o.available && o.title === query && o.price <= budget);
    expect(exact).toHaveLength(Number(expected));
    const old = row.old.map((n) => offers[n]!).filter((o) => exact.includes(o));
    expect(old.length === exact.length).toBe(oldCorrect);
    expect(row.old).toHaveLength(row.reads);
    expect(row.calls).toBe(offers.length / 4);
    for (const candidates of [offers, received]) {
      const selection = selectProducts(query, candidates, budget);
      expect(selection, '№ ' + id).toEqual(exact);
      expect(Buffer.byteLength(JSON.stringify(selection))).toBeLessThanOrEqual(8192);
      for (const offer of selection) {
        const target = exact[0]!;
        expect(productLink(offer.url)).toEqual({
          marketplace: target.source,
          id: target.sku,
          url: target.url,
        });
        expect(offer.price).toBe(budget - 10);
      }
    }
    hits += exact.length;
    oldHits += old.length;
    cards += offers.length;
    if (row.bytes > 8192) overflow++;
  }
  expect({ hits, oldHits, cards, overflow }).toEqual({
    hits: 29,
    oldHits: 15,
    cards: 240,
    overflow: 12,
  });
});

test('два порядка кандидатов проходят от подменённой страницы до ссылки в ответе', async () => {
  // В архиве сохранены ссылки с заголовком. Для чтения Ozon теперь достаточно артикула.
  const target = (offer: { source: string; sku: string; url: string }) =>
    offer.source === 'ozon' ? 'https://www.ozon.ru/product/' + offer.sku + '/' : offer.url;
  const archive = replay();
  for (const { sample, group, expected } of questions()) {
    const { offers, id, query, budget } = sample;
    const row = archive[id - 1]!;
    const match = offers.find((o) => o.available && o.title === query && o.price <= budget);
    for (const cards of [offers, row.order.map((index) => offers[index]!)]) {
      let queries = 0,
        reads = 0;
      const session = webSearch({
        market: async (params) => {
          queries++;
          return cards
            .filter((c) => c.source === params.marketplace)
            .map((c) => ({ url: c.url, title: c.title, excerpt: '' }));
        },
        read: async (url) => {
          reads++;
          const c = offers.find((o) => target(o) === url)!;
          const prices =
            c.price + ' ₽' + (c.conditionalPrice ? '; по карте ' + c.conditionalPrice + ' ₽' : '');
          const stock = c.available ? 'В наличии' : 'Нет в наличии';
          const body = Buffer.from(
            '<h1>' +
              c.title +
              '</h1><p>Вариант: стандарт</p><p>SKU: ' +
              c.sku +
              '</p><p>Номер предложения: ' +
              c.sku +
              '</p><p>Продавец: ' +
              c.seller +
              '</p><p>Город: Москва</p><p>' +
              prices +
              '</p><p>' +
              stock +
              '</p>',
          );
          return { kind: 'ok', url, type: 'text/html', body };
        },
      })(new AbortController().signal, () => true);
      const web = webTools({
        checkProducts: permit(),
        session,
        providerTools: true,
        group: true,
        current: () => true,
        text: query + ' до ' + budget + ' ₽',
      });
      const name = group === 'three' ? 'product_compare' : 'product_search';
      const op = web.tools.find((tool) => tool.name === name)!;
      const args = { query, budget, ...(group === 'three' ? {} : { marketplace: group }) };
      const result = await op.execute(args, {} as ToolContext, {
        id: 'market',
        name,
        arguments: JSON.stringify(args),
      });
      const entries = JSON.parse(result.text).results;
      expect([queries, reads]).toEqual([row.calls + Number(group === 'three'), offers.length]);
      expect(entries, '№ ' + id).toHaveLength(Number(expected));
      if (!match) continue;
      const item = entries[0];
      expect(item.offer).toMatchObject({
        price: match.price,
        marketplace: match.source,
        available: true,
      });
      const answer = web.finish('Цена ' + item.offer.price + ' ₽ [[material:' + item.ref + ']]');
      expect(answer.text).toBe('Цена ' + match.price + ' ₽ ' + target(match));
      expect(answer.products?.items[0]?.url).toBe(target(match));
    }
  }
});

test('MCP не выбирает площадку, цену и разрешения за Пенька', async () => {
  const sample = questions()[0]!.sample;
  const request = {
    service: 'market',
    name: 'compare_prices',
    args: { query: sample.query, sources: ['ozon'] },
  } as const;
  const invoke = async () => selectProducts(sample.query, sample.offers, sample.budget);
  const session = experiment({
    signal: new AbortController().signal,
    remainingMs: 28000,
    current: () => true,
    grants: [{ ...request, urls: [] }],
    resolve: async () => [],
    transport: async () => {
      throw Error('В офлайн-опыте нет внешних вызовов');
    },
  });
  for (const args of [
    { query: sample.query },
    { ...request.args, sources: ['wildberries'] },
    { ...request.args, include_browser: true },
  ]) {
    await expect(session.call({ ...request, args }, invoke)).resolves.toEqual({ status: 'denied' });
  }
  await expect(session.call({ ...request, name: 'compare_basket' }, invoke)).resolves.toEqual({
    status: 'denied',
  });
  const result = await session.call(request, invoke);
  expect(result).toMatchObject({ status: 'ok', value: [{ price: 29990 }] });
  expect(session.diagnostics).toHaveLength(1);
  expect(session.diagnostics[0]?.reads).toBe(0);
  const unavailable = sample.offers.filter((o) => o.price !== 29990);
  expect(selectProducts(sample.query, unavailable, sample.budget)).toEqual([]);
});
