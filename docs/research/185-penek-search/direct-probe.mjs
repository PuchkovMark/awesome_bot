// Только открытые примеры из исследования. Запуск вручную после npm run build.
import { channel } from 'node:diagnostics_channel';
import { publicResources } from '../../../dist/web-search/public-resource.js';
import { openPublicPage } from '../../../dist/web-search/public-page.js';
import { productLink, sameProductLink } from '../../../dist/web-search/products.js';
if (process.argv.length !== 3 || process.argv[2] !== '--public') {
  throw new Error('Для явной публичной проверки требуется --public.');
}
const read = publicResources();
const codes = [];
channel('http.client.response.finish').subscribe(({ response }) => codes.push(response.statusCode));
async function check(label, operation) {
  codes.length = 0;
  const started = performance.now();
  const result = await operation(AbortSignal.timeout(6000));
  console.log(
    JSON.stringify({ label, codes, ms: Math.round(performance.now() - started), ...result }),
  );
}
const examples = [
  [
    'ozon',
    'https://www.ozon.ru/search/?text=',
    ['https://www.ozon.ru/product/3505990037/', 'https://www.ozon.ru/product/3219774496/'],
  ],
  [
    'wildberries',
    'https://www.wildberries.ru/catalog/0/search.aspx?search=',
    ['https://www.wildberries.ru/catalog/366125524/detail.aspx'],
  ],
  [
    'yandex_market',
    'https://market.yandex.ru/search?text=',
    ['https://market.yandex.ru/card/smartfon-samsung-galaxy-a56-8256-gb-svetlo-seryy/4442314929'],
  ],
  ['avito', 'https://www.avito.ru/moskva/telefony?q=', []],
];
for (const [store, search, cards] of examples) {
  for (const [op, q] of [
    ['search', 'Galaxy A56 8/256 светло-серый'],
    ['empty', 'azx397qwbnoresults'],
  ]) {
    await check(store + ' ' + op, async (signal) => {
      const url = new URL(search + encodeURIComponent(q));
      const page = await openPublicPage(
        read,
        url.href,
        signal,
        (next) => next.origin === url.origin && next.pathname === url.pathname,
      );
      if (page.kind !== 'ok') return page;
      const blocked = /captcha|подтвердите|не робот|доступ ограничен|проверка браузера/iu.test(
        page.title + ' ' + page.text,
      );
      return { kind: blocked ? 'blocked' : 'unchecked_list' };
    });
  }
  for (const url of cards) {
    const link = productLink(url);
    await check(store + ' ' + link.id, async (signal) => {
      const page = await openPublicPage(read, url, signal, (next) => sameProductLink(link, next));
      return page.kind !== 'ok'
        ? page
        : { kind: 'unconfirmed', idFound: page.text.includes(link.id) };
    });
  }
  if (store !== 'wildberries') continue;
  for (const [id, basket] of [
    [366125524, 21],
    [332927668, 20],
    [133848960, 10],
    [403762683, 23],
    [8655491, 1],
    [604361542, 30],
  ]) {
    const base =
      `https://basket-` +
      String(basket).padStart(2, '0') +
      '.wbbasket.ru/vol' +
      Math.floor(id / 100000) +
      '/part' +
      Math.floor(id / 1000) +
      '/' +
      id +
      '/info/';
    for (const file of ['ru/card.json', 'price-history.json']) {
      await check('wb ' + id + ' ' + file, async (signal) => {
        const response = await read(base + file, {
          types: (type) => /^application\/json/iu.test(type),
          bytes: 480000,
          signal,
          redirect: () => false,
        });
        if (response.kind !== 'ok') return response;
        const data = JSON.parse(response.body.toString('utf8'));
        if (Array.isArray(data))
          return { kind: 'history', count: data.length, date: data.at(-1)?.dt };
        const options = data.options ?? [];
        return {
          kind: data.nm_id === id ? 'matched' : 'wrong_id',
          bytes: response.body.length,
          fields: options
            .filter((f) =>
              /^(ISBN|Количество страниц|Объем встроенной памяти|Объем оперативной памяти|Цвет|Модель)$/iu.test(
                f.name,
              ),
            )
            .map(({ name, value }) => [name, value]),
        };
      });
    }
  }
}
