import { expect, test, vi } from 'vitest';
import { webSearch } from '../src/web-search/search';
import type { SearchQuery } from '../src/web-search/types';
import { card, row, base } from './fixtures/direct-markets';
import { fixture, peer, until } from './helpers/application-response-fixture';
import { productClient } from './helpers/product-check';
import { searchTurn } from './helpers/search-turn';

const source = row('ozon', '15234');
const limit = { markets: ['ozon'] } as const;
const selected = { mode: 'continue', markets: 'keep', position: 1 } as const;

test.each([peer, 41])(
  'полная цена, проверка по номеру и отказ чтения в чате %i',
  async (destination) => {
    let refused = false;
    const market = vi.fn(async (request: SearchQuery) =>
      request.marketplace === 'ozon' ? [source] : [],
    );
    const read = vi.fn(async (url: string) =>
      refused ? { kind: 'unavailable' as const } : card(url, source.title, 'Цена: 29 990,99 ₽'),
    );
    const app = await fixture({
      taskChoiceClient: productClient(limit, limit, limit, selected, selected),
      webSearch: webSearch({ market, read }),
    });
    try {
      if (destination === 41) {
        app.submit('Привет', 41, undefined, 41);
        await until(() =>
          expect(app.sends.some((s) => s.peer_id === 41 && s.text.includes('Tavily'))).toBe(true),
        );
      }
      const show = (data: { results?: { offer: { price: number }; ref: string }[] }) => {
        const item = data.results?.[0];
        if (!item) return 'Подтвердить предложение в бюджете не удалось.';
        return (
          'Цена ' +
          item.offer.price.toFixed(2).replace('.', ',') +
          ' ₽ [[material:' +
          item.ref +
          ']]'
        );
      };
      for (const [index, budget] of [100, 29990, 29991].entries()) {
        app.at(2000 * (index + 1));
        const search = await searchTurn(
          app,
          'Galaxy A56 на Ozon весом до 250 г, цена до ' + budget + ' ₽',
          'product_search',
          { query: base.query, marketplace: 'ozon', budget },
          show,
          destination,
        );
        expect(market.mock.calls.at(-1)?.[0].budget).toBe(budget);
        if (budget < 29991) {
          expect(search.actual.results).toEqual([]);
          expect(search.sent.text).not.toContain('₽');
          continue;
        }
        expect(search.actual.results[0].offer.price).toBe(29990.99);
        expect(search.sent.text).toContain('29990,99 ₽ ' + source.url);
        expect(
          JSON.parse(
            app.db.prepare('SELECT selection FROM web_product_lists').pluck().get() as string,
          ),
        ).toMatchObject({ budget });
        app.at(8000);
        const details = await searchTurn(
          app,
          'Проверь первый ещё раз',
          'product_details',
          { position: 1 },
          show,
          destination,
          search.sent,
        );
        expect(details.actual.results[0].offer.price).toBe(29990.99);
        expect(details.sent.text).toBe(search.sent.text);
        refused = true;
        app.at(13000);
        const failure = await searchTurn(
          app,
          'Проверь цену первого',
          'product_details',
          { position: 1 },
          (data) => (data.status === 'unavailable' ? 'Не удалось открыть карточку.' : show(data)),
          destination,
          search.sent,
        );
        expect(failure.actual.status).toBe('unavailable');
        expect(failure.sent.text).toBe('Не удалось открыть карточку.');
      }
      expect(read).toHaveBeenCalledTimes(5);
    } finally {
      await app.close();
    }
  },
  90000,
);
