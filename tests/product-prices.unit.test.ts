import { expect, test } from 'vitest';
import { readOffer, selectProducts } from '../src/web-search/products';
import { loadMarketCard } from '../src/web-search/marketplaces/card';
import { productMention } from '../src/web-search/product-evidence';
import { base, card, control, row } from './fixtures/direct-markets';

const { title, url } = row('ozon', '12');

async function prices(body: string) {
  const opened = await loadMarketCard(
    { marketplace: 'ozon', id: '12', url },
    async () => card(url, title, body.replaceAll('\n', '</p><p>')),
    control,
  );
  if (!('offer' in opened)) throw new Error(opened.failure);
  return [readOffer(url, title, body)!, opened.offer];
}

test.each([
  ['29 990,99 ₽', 29990.99],
  ['29\u00a0990,99 руб.', 29990.99],
  ['29\u202f990,99 рублей', 29990.99],
  ['29990.99 ₽', 29990.99],
  ['29 990 ₽', 29990],
  ['29 990,00 ₽', 29990],
  ['99 ₽', 99],
] as const)('полная цена %s одинакова при прямом чтении и через карточку', async (value, price) => {
  for (const offer of await prices('Цена: ' + value)) {
    expect(offer.price).toBe(price);
    for (const budget of [100, 29990, 29991])
      expect(selectProducts(base.query, [offer], budget)).toEqual(price <= budget ? [offer] : []);
  }
});

test('внутри рубля предложения идут по возрастанию полной цены', () => {
  const offers = ['99', '01', '10'].map((kopecks, index) =>
    readOffer(row('ozon', String(index + 1)).url, title, '29 990,' + kopecks + ' ₽')!,
  );
  expect(selectProducts(base.query, offers).map((item) => item.price)).toEqual([
    29990.01, 29990.1, 29990.99,
  ]);
});

test.each([
  'Цена 29 990, ₽',
  'Цена 29 990,9 ₽',
  'Цена 29 990,999 ₽',
  'Цена 29,990.99 ₽',
  'Цена 29 990, 99 ₽',
  'Цена 29.990 ₽',
  'Цена 29 99 ₽',
  'Цена 29 990,\n99 ₽',
  'Цена 29 990,99 ₽ в месяц',
  'Цена от 99 ₽',
  'Скидка 99 ₽',
  'Старая цена\n29 990,99 ₽',
  'Цена 29 990,99 ₽\nПлатёж в месяц',
  'Цена 29 990,99 ₽ и 99 ₽',
  'Цена 29 990,99 ₽\nПо карте\n32 000 ₽',
  'Цена 29 000 ₽ по карте 32 000 ₽',
  'Похожие товары\nЦена 99 ₽',
])('не подтверждает цену по «%s»', async (value) => {
  for (const offer of await prices(value)) expect(offer.price).toBeUndefined();
});

test.each([
  ['По карте Ozon', 'карта'],
  ['С кошельком WB', 'кошелёк'],
  ['С подпиской', 'подписка'],
] as const)('сохраняет условие «%s» по обе стороны суммы', async (label, payment) => {
  const price = '29 000,01 ₽';
  for (const description of [
    label + ' ' + price,
    label + '\nЦена: ' + price,
    'Цена: ' + price + ', ' + label,
    'Цена: ' + price + '\n' + label,
  ]) {
    for (const offer of await prices(description)) {
      expect(offer, description).toMatchObject({ conditionalPrice: 29000.01, payment });
      expect(offer.price).toBeUndefined();
      expect(selectProducts(base.query + ' без карты', [offer], 30000)).toEqual([]);
    }
  }
});

test.each([
  'По карте 29 000 ₽, без карты 32 000 ₽',
  '29 000 ₽ по карте и 32 000 ₽ без карты',
  'Цена 29 000 ₽, по карте Ozon\nЦена без карты 32 000 ₽',
  'Цена без карты 32 000 ₽\nПо карте Ozon\n29 000 ₽',
  'Цена 29 000 ₽\nПо карте Ozon\n32 000 ₽ без карты',
])('обычная и условная цена в «%s» привязаны к своим условиям', async (value) => {
  for (const offer of await prices(value)) {
    expect(offer).toMatchObject({ price: 32000, conditionalPrice: 29000, payment: 'карта' });
    expect(selectProducts(base.query + ' без карты', [offer], 30000)).toEqual([]);
  }
});

test('условия другого товара и доставка не меняют цену, выдержка не доказывает стоимость', async () => {
  for (const offer of await prices(
    'Цена 29 000 ₽\nДоставка: 500 ₽\nПохожие товары\nПо карте Ozon',
  )) {
    expect(offer.price).toBe(29000);
    expect(offer.conditionalPrice).toBeUndefined();
  }
  expect(
    productMention(base, {
      url: 'https://www.ozon.ru/seller/phone-55/',
      title: 'Телефоны',
      excerpt: title + ' — 29 990,99 ₽',
    })?.excerpt,
  ).toBe(title);
});
