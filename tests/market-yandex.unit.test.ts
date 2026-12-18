import { expect, test } from 'vitest';
import { webSearch } from '../src/web-search/search';
import { base, row, control, card } from './fixtures/direct-markets';
test('номер в строке без округления, расхождение сниппета на 6 009 ₽ не выдаётся за скидку', async () => {
  const id = '256029215403950080';
  const data = row('yandex_market', id);
  const first = data.url + '?sku=11&offerId=12';
  const second = data.url + '?sku=11&offerId=13';
  const market = async () =>
    [first, second, second].map((url) => ({ ...data, url, excerpt: 'прошлая цена 22 991 ₽' }));
  const api = webSearch({
    market,
    read: async (url) =>
      card(
        url,
        base.query,
        '29 000 ₽',
        '<p>SKU: 11</p><p>Номер предложения: ' + (url === first ? '12' : '13') + '</p>',
      ),
  })(control, () => true);
  const found = (await api.search({ ...base, marketplace: 'yandex_market' })).found;
  expect(found.map((item) => item.offer?.productId)).toEqual([id, id]);
  expect(found.map((item) => item.offer?.offerId)).toEqual(['12', '13']);
  expect(found.map((item) => item.offer?.price)).toEqual([29000, 29000]);
  expect(JSON.stringify(found)).not.toMatch(/22 991|скидка/);
});
test('подмена продавца, неверный SKU и неизвестная цена не подтверждают бюджет', async () => {
  const item = row('yandex_market', '24680');
  const api = webSearch({
    market: async () => [],
    read: async (url) =>
      card(url, base.query, '5 000 ₽', '<p>SKU: 11</p><p>Номер предложения: 12</p>'),
  })(control, () => true);
  expect(await api.productPage(item.url + '?sku=11&offerId=13')).toBeUndefined();
  expect(await api.productPage(item.url + '?sku=12')).toBeUndefined();
});
