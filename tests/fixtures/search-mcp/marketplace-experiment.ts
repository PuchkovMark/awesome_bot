import { readFileSync } from 'node:fs';

export const markets = ['ozon', 'wildberries', 'yandex_market'] as const;
type Market = (typeof markets)[number];
export type Card = {
  source: Market;
  sku: string;
  url: string;
  seller: string;
  title: string;
  price: number;
  available: boolean;
  conditionalPrice?: number;
};
const link = {
  ozon: (id: string) => `https://www.ozon.ru/product/telefon-${id}/`,
  wildberries: (id: string) => `https://www.wildberries.ru/catalog/${id}/detail.aspx`,
  yandex_market: (id: string) => `https://market.yandex.ru/card/telefon/${id}`,
};

function table(file: string) {
  return readFileSync(
    new URL('../../../docs/research/185-penek-search/' + file + '.csv', import.meta.url),
    'utf8',
  )
    .trim()
    .split('\n')
    .slice(1)
    .map((line) => line.split(','));
}

// Положение подходящей карточки фиксируем до измерений, независимо от ответа алгоритма.
const variants = [
  'Samsung Galaxy A56 8/128',
  'Apple iPhone 15 64GB',
  'Sony WH-1000XM5 White',
  'Samsung 990 PRO 1TB',
  'Xiaomi Redmi Note 13 6/128',
  'Roborock Q7 Max',
  'Яндекс Станция Мини 2',
  'Logitech MX Master 2S',
];
const multiple = [4, 2, 4, 3, 1, 2, 1, 4, 4, 0, 2, 4];
const single = [4, 2, 4, 3, 0, 0, 1, 4];
export function questions() {
  return table('products').map((cols) => {
    const id = Number(cols[0]);
    const model = cols[1]!,
      budget = Number(cols[2]);
    const stores = markets.filter((m) => cols[3] === 'three' || cols[3] === m);
    const variant =
      variants[(id <= 24 ? (id - 1) % 8 : [0, 1, 2, 3, 4, 5, 6, 7, 0, 2, 3, 7][id - 25])!]!;
    const offers = stores.flatMap((source, i) => {
      const position =
        stores.length === 1 ? single[(id - 1) % 8]! : i === (id - 25) % 3 ? multiple[id - 25]! : 0;
      function offer(
        n: number,
        title: string,
        price: number,
        available = true,
        conditionalPrice?: number,
      ): Card {
        const sku = String(1000000000 + id * 100 + i * 10 + n);
        return {
          source,
          sku,
          url: link[source](sku),
          seller: 'Shop' + (n + 1),
          title,
          price,
          available,
          ...(conditionalPrice === undefined ? {} : { conditionalPrice }),
        };
      }
      const cards = [
        offer(0, 'Чехол для ' + model, 599),
        offer(1, variant, budget - 2010),
        offer(2, model, budget + 2990, true, budget - 1010),
      ];
      if (position) cards.splice(position - 1, 0, offer(3, model, budget - 10));
      else
        cards.push(
          (id + i) % 2
            ? offer(3, model, budget + 100, true, budget - 10)
            : offer(3, model, budget - 10, false),
        );
      return cards;
    });
    const sample = { id, query: model, budget, offers };
    return { sample, expected: cols[4] === '1', oldCorrect: cols[7] === '1', group: cols[3]! };
  });
}

export function replay() {
  return table('marketplace-mcp').map(
    ([id, digest, order, preferred, latency, bytes, old, oldMs, calls, reads]) => ({
      id: Number(id),
      digest,
      order: order!.split(' ').map(Number),
      preferred: Number(preferred),
      latency: Number(latency),
      bytes: Number(bytes),
      old: old!.split(' ').map(Number),
      oldMs: Number(oldMs),
      calls: Number(calls),
      reads: Number(reads),
    }),
  );
}
