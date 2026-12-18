import { expect, test, vi } from 'vitest';
import { wbDetails, wbHistory, wbFiles } from '../src/web-search/marketplaces/wildberries';
import { productLink } from '../src/web-search/products';
import { webSearch } from '../src/web-search/search';
import { row, jsonFile, control } from './fixtures/direct-markets';

test.each([
  ['366125524', 21],
  ['332927668', 20],
  ['133848960', 10],
  ['403762683', 23],
  ['8655491', 1],
  ['604361542', 30],
] as const)(
  'публичный файл WB %s открывается по известному артикулу без поиска',
  async (id, basket) => {
    const url = row('wildberries', id).url;
    const files = wbFiles(id)!;
    expect(new URL(files.facts).hostname).toBe(
      'basket-' + String(basket).padStart(2, '0') + '.wbbasket.ru',
    );
    const market = vi.fn();
    const read = vi.fn(async (address: string) =>
      address === files.facts
        ? jsonFile(address, {
            nm_id: Number(id),
            imt_name: 'Название ' + id,
            options: [
              { name: 'Цвет', value: 'серый' },
              { name: 'Код ТРУ', value: 'секрет' },
            ],
          })
        : { kind: 'unavailable' as const },
    );
    const api = webSearch({ market, read })(control, () => true);
    const data = await api.productPage(url);
    expect(data?.offer).toMatchObject({
      url,
      productId: id,
      evidence: 'specifications',
      facts: ['Цвет: серый'],
    });
    expect(data?.offer).not.toHaveProperty('price');
    expect(data?.offer).not.toHaveProperty('available');
    expect(market).not.toHaveBeenCalled();
    expect(read).toHaveBeenCalledTimes(2);
  },
);

test('проверка nm_id до принятия характеристик, в истории только дата и единицы', async () => {
  const link = productLink(row('wildberries', '366125524').url)!;
  expect(
    await wbDetails(
      link,
      async (url) => jsonFile(url, { nm_id: 133848960, imt_name: 'Мышь' }),
      control,
    ),
  ).toBeUndefined();
  const history = await wbHistory(
    link,
    async (url) =>
      jsonFile(url, [
        { dt: 1780790400, price: { RUB: 3238400 } },
        { dt: 1700000000, price: { RUB: 100 } },
        { dt: 5000000000, price: { RUB: 200 } },
      ]),
    control,
  );
  expect(history).toEqual({ date: '2026-06-07', rubles: 32384 });
  const mouse = productLink(row('wildberries', '133848960').url)!;
  expect(
    await wbHistory(
      mouse,
      async (url) => jsonFile(url, [{ dt: 1788652800, price: { RUB: 109200 } }]),
      control,
    ),
  ).toEqual({ date: '2026-09-06', rubles: 1092 });
  expect(await wbHistory(mouse, async () => ({ kind: 'unavailable' }), control)).toBeUndefined();
});
test('разные ISBN и число страниц сохраняются вместе с проверенным артикулом', async () => {
  for (const [id, pages, isbn] of [
    ['8655491', 256, '978-5-17-114346-6'],
    ['604361542', 296, '978-5-17-171095-8'],
  ] as const) {
    const link = productLink(row('wildberries', id).url)!;
    const details = await wbDetails(
      link,
      async (url) =>
        jsonFile(url, {
          nm_id: Number(id),
          imt_name: 'Пикник на обочине',
          options: [
            { name: 'ISBN/ISSN', value: isbn },
            { name: 'Количество страниц', value: pages + ' страниц' },
          ],
        }),
      control,
    );
    expect(details?.facts).toEqual([
      'ISBN/ISSN: ' + isbn,
      'Количество страниц: ' + pages + ' страниц',
    ]);
  }
});
