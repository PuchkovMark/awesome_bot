import { expect, test, vi } from 'vitest';
import { fixture, until, peer } from './helpers/application-response-fixture';
import { searchTurn } from './helpers/search-turn';
import { webSearch } from '../src/web-search/search';
import type { SearchQuery } from '../src/web-search/types';

test.each([peer, 41])(
  'цепочка про пылесосы сохраняет показанный порядок в VK %i',
  async (destination) => {
    let price = 24000;
    const urls = ['https://ozon.ru/product/clean-99/', 'https://ozon.ru/product/clean-12/'];
    const search = vi.fn(async (q: SearchQuery) =>
      urls.map((url, i) => ({ url, title: 'Робот-пылесос ' + (i ? 'B' : 'A'), excerpt: q.query })),
    );
    const app = await fixture({
      webSearch: webSearch({
        serper: search,
        read: async (url) => {
          const second = url === urls[1];
          return {
            kind: 'ok',
            url,
            type: 'text/html',
            body: Buffer.from(
              '<h1>Робот-пылесос ' +
                (second ? 'B' : 'A') +
                '</h1><p>' +
                (second ? price : 21000) +
                ' ₽</p><p>Для ковров и шерсти кошки</p><p>Отзыв: щётка часто застревает</p><p>Отзыв: курьер опоздал</p><p>Отзыв: заедает щётка</p>',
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
      await searchTurn(
        app,
        'А если добавить ещё пять тысяч?',
        'product_search',
        { previous: true },
        list,
        destination,
      );
      expect(search.mock.calls.at(-1)?.[0]).toMatchObject({ query: q, budget: 30000 });
    } finally {
      await app.close();
    }
  },
  60000,
);
