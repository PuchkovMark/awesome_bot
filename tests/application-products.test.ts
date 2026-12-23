import { productClient } from './helpers/product-check';
import { expect, test, vi } from 'vitest';
import { fixture, until, peer, mention, answer } from './helpers/application-response-fixture';
import { searchTurn } from './helpers/search-turn';
import { webSearch } from '../src/web-search/search';
import type { SearchQuery } from '../src/web-search/types';

test.each([peer, 41])(
  'цепочка про пылесосы сохраняет показанный порядок в VK %i',
  async (destination) => {
    let price = 24000;
    const urls = ['https://ozon.ru/product/99/', 'https://ozon.ru/product/12/'];
    const search = vi.fn(async (q: SearchQuery) =>
      urls.map((url, i) => ({ url, title: 'Робот-пылесос ' + (i ? 'B' : 'A'), excerpt: q.query })),
    );
    const app = await fixture({
      taskChoiceClient: productClient(
        {},
        { mode: 'continue', markets: ['ozon'] },
        { mode: 'continue', markets: 'keep', position: 2 },
        { mode: 'continue', markets: 'keep', budget: 30000 },
      ),
      // Проверяем и четвёртую схему поиска на том же небольшом окне.
      modelContextTokens: 16000,
      webSearch: webSearch({
        market: search,
        read: async (url) => {
          const second = url === urls[1];
          return {
            kind: 'ok',
            url,
            type: 'text/html',
            body: Buffer.from(
              '<h1>Робот-пылесос ' +
                (second ? 'B' : 'A') +
                '</h1><p>Продавец: Магазин</p><p>Вариант: стандарт</p><p>Город: Москва</p><p>' +
                (second ? price : 21000) +
                ' ₽</p><p>Для ковров и шерсти кошки</p><p>Отзыв 1 (артикул 12): щётка часто застревает</p><p>Отзыв 2 (артикул 12): курьер опоздал</p><p>Отзыв 3 (артикул 12): заедает щётка</p>',
            ),
          };
        },
      }),
    });
    try {
      if (destination === 41) {
        app.submit('Привет', 41, undefined, 41);
        await until(() =>
          expect(app.sends.some((s) => s.peer_id === 41 && s.text.includes('Tavily'))).toBe(true),
        );
      }
      const list = (result: { results: { ref: string; title: string }[] }) =>
        result.results
          .map((row, i) => i + 1 + '. ' + row.title + ' [[material:' + row.ref + ']]')
          .join('\n');
      const q = 'робот-пылесос кошка ковры';
      const first = await searchTurn(
        app,
        'Подбери робот-пылесос до 25 000 ₽, дома кошка и ковры',
        'product_search',
        { query: q, budget: 25000 },
        list,
        destination,
      );
      expect(first.sent.text).toContain(urls[1]);
      expect(app.db.prepare('SELECT count(*) FROM web_product_lists').pluck().get()).toBe(1);
      app.at(2000);
      const next = await searchTurn(
        app,
        'А на Озоне дешевле?',
        'product_compare',
        { previous: true },
        list,
        destination,
        first.sent,
      );
      expect(next.sent.text).toContain(urls[0]);
      expect(search.mock.calls.at(-1)?.[0]).toMatchObject({
        query: q,
        marketplace: 'ozon',
        budget: 25000,
      });
      await app.restart(true, destination === peer ? [] : [destination]);
      app.at(4000);
      price = 19500;
      const reviews = await searchTurn(
        app,
        'На что жалуются у второго?',
        'product_reviews',
        { position: 2 },
        (r) => 'У ' + r.results[0].title + ' жалуются на щётку.',
        destination,
        next.sent,
      );
      const details = reviews.actual.results[0];
      expect(details.title).toBe('Робот-пылесос B');
      expect(details.offer.price).toBe(price);
      expect(JSON.parse(details.excerpt)).toMatchObject({
        repeatedTerms: ['щетка'],
        delivery: ['курьер опоздал'],
      });
      app.at(6000);
      const increased = await searchTurn(
        app,
        'А если добавить ещё пять тысяч?',
        'product_search',
        { previous: true },
        list,
        destination,
      );
      expect(increased.sent.text).toContain(urls[1]);
      expect(search.mock.calls.at(-1)?.[0]).toMatchObject({ query: q, budget: 30000 });
    } finally {
      await app.close();
    }
  },
  60000,
);

const beer = 'Безалкогольный протеиновый лагер «00:00 Whey Not?»';
const catalog = {
  url: 'https://www.ozon.ru/seller/afanasy/produkty-pitaniya-9200/afanasiy-84803524/',
  title: 'Частная Пивоварня Афанасий',
  excerpt: beer + ' — 990 ₽ в наличии',
};

test.each([peer, 41])(
  'вместо пустоты показываем упоминание в каталоге, чат %i',
  async (destination) => {
    const read = vi.fn();
    const app = await fixture({
      taskChoiceClient: productClient({ markets: ['ozon'] }),
      webSearch: webSearch({
        market: async () => [catalog],
        tavily: async () => 'unavailable',
        read,
      }),
    });
    try {
      if (destination === 41) {
        app.submit('Привет', 41, undefined, 41);
        await until(() =>
          expect(app.sends.some((s) => s.peer_id === 41 && s.text.includes('Tavily'))).toBe(true),
        );
      }
      const product = destination !== peer;
      const result = await searchTurn(
        app,
        'Кто-то на Озоне продаёт протеиновое пиво?',
        product ? 'product_search' : 'web_search',
        { query: 'протеиновое пиво', marketplace: 'ozon', ...(!product && { kind: 'product' }) },
        (data) =>
          product
            ? 'Выдача пустая.'
            : 'В поисковой выдаче есть ' +
              data.mentions[0].excerpt +
              '. Цену и наличие подтвердить не могу. [[link:' +
              data.mentions[0].ref +
              ']]',
        destination,
      );
      expect(result.actual).toMatchObject({
        status: 'partial',
        results: [],
        mentions: [{ marketplace: 'ozon', source: 'seller', excerpt: beer }],
      });
      expect(result.sent.text).toContain(beer);
      expect(result.sent.text).toContain(catalog.url);
      expect(result.sent.text).not.toContain('Выдача пустая');
      expect(result.sent.text).not.toContain('990');
      expect(app.db.prepare('SELECT count(*) FROM web_product_lists').pluck().get()).toBe(0);
      expect(read).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  },
  30000,
);

test('каталог после проверенных ссылок не становится вторым предложением на трёх площадках', async () => {
  const urls = [
    'https://www.ozon.ru/product/11/',
    'https://www.wildberries.ru/catalog/22/detail.aspx',
    'https://market.yandex.ru/card/lager/33',
  ];
  const opened: string[] = [];
  const app = await fixture({
    taskChoiceClient: productClient({}, { mode: 'continue', position: 2, markets: 'keep' }),
    webSearch: webSearch({
      market: async () => [
        { ...catalog, url: catalog.url + '?utm_source=trace&click_id=123' },
        ...urls.map((url) => ({
          url: url + '?utm_source=trace&click_id=123',
          title: beer,
          excerpt: '',
        })),
      ],
      read: async (url) => {
        opened.push(url);
        return {
          kind: 'ok',
          url,
          type: 'text/html',
          body: Buffer.from(
            '<h1>' +
              beer +
              '</h1><p>Продавец: Магазин</p><p>Вариант: стандарт</p><p>Город: Москва</p><p>В наличии</p><p>SKU: 13</p><p>Номер предложения: 72</p><p>' +
              (100 + urls.indexOf(url)) +
              ' ₽</p>',
          ),
        };
      },
    }),
  });
  try {
    const first = await searchTurn(
      app,
      'Сравни протеиновое пиво до 150 рублей в наличии',
      'product_compare',
      { query: 'протеиновое пиво', budget: 150 },
      (data) =>
        '[[link:' +
        data.mentions[0].ref +
        ']]' +
        data.results
          .map(
            (item: { ref: string }, i: number) => i + 1 + '. Лагер [[material:' + item.ref + ']]',
          )
          .join('\n'),
    );
    expect(first.actual.results).toHaveLength(3);
    expect(first.sent.text.match(/https:\/\/\S+/gu)).toEqual([...urls, catalog.url]);
    app.at(2000);
    expect(app.db.prepare('SELECT count(*) FROM web_product_lists').pluck().get()).toBe(1);
    expect(app.db.prepare('SELECT selection FROM web_product_lists').pluck().get()).not.toMatch(
      /utm_source|click_id|seller\/afanasy/u,
    );
    const next = await searchTurn(
      app,
      'Покажи второй',
      'product_details',
      { position: 2 },
      (data) => 'Лагер [[material:' + data.results[0].ref + ']]',
      peer,
      first.sent,
    );
    expect(opened).toEqual([...urls, urls[1]]);
    expect(next.sent.text).toContain(urls[1]);
    expect(next.sent.text).not.toContain(catalog.url);
  } finally {
    await app.close();
  }
}, 30000);

test('после find_tools текст DSML не исполняется и не уходит в VK', async () => {
  const provider = vi.fn(async () => []);
  const clarification = 'Глянуть именно на Озоне?';
  const wording = vi.fn(async () => ({ ...answer, text: 'Привет!\n{{data}}' }));
  const app = await fixture({
    webSearch: webSearch({ serper: provider }),
    personaClient: { complete: wording },
  });
  try {
    wording.mockClear().mockResolvedValueOnce({ ...answer, text: clarification });
    app.complete
      .mockResolvedValueOnce({
        kind: 'tool_calls',
        text: null,
        usage: answer.usage,
        calls: [{ id: 'schema', name: 'find_tools', arguments: '{"query":"web_search"}' }],
      })
      .mockResolvedValueOnce({
        ...answer,
        text: '<｜DSML｜ calls><｜DSML｜ invoke name="web_search">секрет</｜DSML｜ invoke></｜DSML｜ calls>',
      });
    const trace = await app.trace(app.submit(mention + ' Найди протеиновое пиво на Озоне'), 10000);
    expect(trace.payload.tools.map((t) => t.name)).toEqual(['find_tools']);
    expect(provider).not.toHaveBeenCalled();
    expect(app.sends.at(-1)?.text).toBe(clarification);
    expect(wording).toHaveBeenCalledOnce();
    expect(app.complete).toHaveBeenCalledTimes(2);
  } finally {
    await app.close();
  }
}, 20000);

test('служебный текст после настоящего поиска заменяется только проверенным результатом', async () => {
  const url = 'https://www.ozon.ru/product/11/';
  const provider = vi.fn(async () => [{ url, title: beer, excerpt: '' }]);
  const app = await fixture({
    taskChoiceClient: productClient({ markets: ['ozon'] }),
    webSearch: webSearch({
      market: provider,
      read: async () => ({
        kind: 'ok',
        url,
        type: 'text/html',
        body: Buffer.from('<h1>' + beer + '</h1>'),
      }),
    }),
  });
  try {
    const result = await searchTurn(
      app,
      'Проверь протеиновое пиво на Ozon',
      'product_search',
      { query: 'протеиновое пиво' },
      () => '<dsml:invoke name="web_search">второй поиск',
    );
    expect(result.sent.text).toContain(url);
    expect(result.sent.text).not.toMatch(/dsml|второй поиск/iu);
    expect(provider).toHaveBeenCalledTimes(1);
  } finally {
    await app.close();
  }
}, 20000);
