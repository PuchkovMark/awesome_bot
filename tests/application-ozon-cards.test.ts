import { expect, test, vi } from 'vitest';
import { productClient } from './helpers/product-check';
import { fixture, until, peer } from './helpers/application-response-fixture';
import { searchTurn } from './helpers/search-turn';
import { webSearch } from '../src/web-search/search';

test.each([peer, 41])(
  'при недоступной карточке до собеседника доходит ссылка из выдачи, чат %i',
  async (destination) => {
    const mobile = destination === 41;
    const query = mobile ? 'Samsung Galaxy A56 8/256 ГБ' : 'протеиновое пиво';
    const resultUrl = 'https://www.ozon.ru/product/3505990037/';
    const search = vi.fn(async () => [
      {
        url: resultUrl.replace(
          '/3505990037/',
          '/some-long-product-heading-from-search-3505990037/?utm_campaign=skip',
        ),
        title: query + ' — 7777 ₽',
        excerpt: 'В наличии за 7777 ₽. Отзывы 5/5.',
      },
    ]);
    const read = vi.fn(async (_url: string) => ({
      kind: 'limit' as const,
      reason: 'redirect' as const,
    }));
    const app = await fixture({
      taskChoiceClient: productClient({ markets: ['ozon'] }),
      webSearch: webSearch({ market: search, read }),
    });
    try {
      if (mobile) {
        app.submit('Привет', 41, undefined, 41);
        await until(() =>
          expect(app.sends.some((s) => s.peer_id === 41 && s.text.includes('Tavily'))).toBe(true),
        );
      }
      const { actual, sent } = await searchTurn(
        app,
        'Есть ли на Ozon ' + query + '?',
        mobile ? 'product_search' : 'web_search',
        { query, marketplace: 'ozon', ...(!mobile && { kind: 'product' }) },
        (data) =>
          mobile
            ? 'Поиск недоступен.'
            : 'В выдаче нашёл подходящее название. [[link:' + data.mentions[0].ref + ']]',
        destination,
      );
      expect(search).toHaveBeenCalledOnce();
      expect(read.mock.calls.map(([url]) => url)).toEqual([resultUrl]);
      expect(actual).toMatchObject({
        status: 'partial',
        results: [],
        cardFailures: ['redirect'],
        mentions: [{ source: 'index', excerpt: query }],
      });
      expect(sent.text).toContain(resultUrl);
      expect(sent.text).toMatch(/карточку не проверил/iu);
      expect(sent.text).not.toMatch(/Поиск недоступен|7777|utm_campaign|5\/5|в наличии/iu);
      expect(app.db.prepare('SELECT COUNT(*) FROM web_product_lists').pluck().get()).toBe(0);
    } finally {
      await app.close();
    }
  },
  35000,
);

test.each([peer, 41])(
  'ложные метки товара не оставляют пустой список в VK, чат %i',
  async (destination) => {
    const search = vi.fn(async () => [
      {
        url: 'https://www.ozon.ru/product/123456/',
        title: 'Протеиновый батончик',
        excerpt: 'Обычное пиво',
      },
    ]);
    const app = await fixture({
      taskChoiceClient: productClient({ markets: ['ozon'] }),
      webSearch: webSearch({
        market: search,
        read: async () => ({ kind: 'limit' as const, reason: 'redirect' as const }),
      }),
    });
    try {
      if (destination === 41) {
        app.submit('Привет', 41, undefined, 41);
        await until(() =>
          expect(app.sends.some((s) => s.peer_id === 41 && s.text.includes('Tavily'))).toBe(true),
        );
      }
      const { sent, actual } = await searchTurn(
        app,
        'Найди протеиновое пиво на Ozon',
        'web_search',
        { query: 'протеиновое пиво', marketplace: 'ozon', kind: 'product' },
        () =>
          'Две ссылки из выдержки\n— [[link:ref_000000000000000001]]\n— [[link:ref_000000000000000002]]',
        destination,
      );
      expect(actual.results).toEqual([]);
      expect(actual.mentions).toBeUndefined();
      expect(sent.text).not.toMatch(/Две ссылки|https:|ref_|—/u);
      expect(sent.text).toMatch(/карточку/iu);
      expect(search).toHaveBeenCalledOnce();
      expect(app.db.prepare('SELECT COUNT(*) FROM web_answer_sources').pluck().get()).toBe(0);
    } finally {
      await app.close();
    }
  },
  30000,
);
