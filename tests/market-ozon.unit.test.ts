import { expect, test } from 'vitest';
import { reviewSummary, taggedReviews } from '../src/web-search/marketplaces/ozon';
import { webSearch } from '../src/web-search/search';
import { base, row, card, control } from './fixtures/direct-markets';
test('тридцать отзывов другой комплектации не дают данных о выбранной', () => {
  const foreign = Array.from(
    { length: 30 },
    (_, i) => 'Отзыв ' + i + ' (артикул 24): плохая камера',
  );
  expect(taggedReviews(foreign, '25')).toEqual([]);
  const target = ['Отзыв 1 (артикул 25): греется экран', 'Отзыв 2 (артикул 25): плохая доставка'];
  const more = ['Отзыв 1 (артикул 25): греется экран', 'Отзыв 3 (артикул 25): экран тусклый'];
  const summary = JSON.parse(reviewSummary(taggedReviews([...foreign, ...target, ...more], '25')));
  expect(summary).toMatchObject({
    count: 3,
    order: 'unknown',
    reviews: 'partial',
    delivery: ['плохая доставка'],
    repeatedTerms: ['экран'],
  });
  expect(JSON.stringify(summary)).not.toContain('камера');
});
test('условная цена по карте не проходит в бюджет 7 000 ₽', async () => {
  const api = webSearch({
    market: async () => [row('ozon', '123')],
    read: async (url) =>
      card(
        url,
        base.query,
        'Цена без карты 7 127 ₽',
        '<p>По карте 6 415 ₽</p><p>Похожие товары</p><p>1 800 ₽</p>',
      ),
  })(control, () => true);
  const result = await api.search(base);
  expect(result.found[0]?.offer).toMatchObject({
    price: 7127,
    conditionalPrice: 6415,
    payment: 'карта',
  });
  expect((await api.search({ ...base, budget: 7000 })).found).toHaveLength(0);
});

test('цена под заголовком старой цены не проходит как текущая', async () => {
  const session = webSearch({
    market: async () => [row('ozon', '123')],
    read: async (url) => card(url, base.query, 'Старая цена', '<p>4 800 ₽</p>'),
  })(control, () => true);
  expect((await session.search({ ...base, budget: 5000 })).found).toHaveLength(0);
});

test.each([
  ['С Ozon Картой', 'карта'],
  ['С подпиской', 'подписка'],
  ['По карте', 'карта'],
])('условие «%s» сохраняется на строке с ценой и в соседнем абзаце', async (label, payment) => {
  for (const separator of [' ', '</p><p>']) {
    const price = label + separator + '6 415 ₽';
    const session = webSearch({
      market: async () => [row('ozon', '123')],
      read: async (url) => card(url, base.query, price),
    })(control, () => true);
    const result = await session.search({ ...base, budget: 7000 });
    expect(result.found).toHaveLength(0);
    const both = webSearch({
      market: async () => [row('ozon', '123')],
      read: async (url) =>
        card(
          url,
          base.query,
          'Цена без карты 7 127 ₽',
          '<p>' + price + '</p><p>Доставка: Завтра</p>',
        ),
    })(control, () => true);
    expect((await both.search(base)).found[0]?.offer).toMatchObject({
      price: 7127,
      conditionalPrice: 6415,
      payment,
      delivery: 'Завтра',
    });
  }
});

test.each([
  'Доставка',
  'Цена за килограмм',
  'Старая цена',
  'Аванс',
  'Купон',
  'Для участников акции',
])('сумма под заголовком «%s» не служит обычной ценой', async (label) => {
  const api = webSearch({
    market: async () => [row('ozon', '123')],
    read: async (url) => card(url, base.query, label, '<p>4 000 ₽</p>'),
  })(control, () => true);
  expect((await api.search({ ...base, budget: 7000 })).found).toHaveLength(0);
});
