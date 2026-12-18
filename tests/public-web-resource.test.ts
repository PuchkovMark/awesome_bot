import { expect, test, vi } from 'vitest';
import { openPublicPage, pageExcerpt } from '../src/web-search/public-page';
import { publicResources, publicUrl } from '../src/web-search/public-resource';

test('проверяет адрес подключения и каждый переход, использует проверенный IP', async () => {
  const resolve = vi.fn(async (host: string) => [
    { address: host === 'inside.example' ? '10.0.0.2' : '93.184.216.34', family: 4 },
  ]);
  const transport = vi.fn(async () => ({
    kind: 'redirect' as const,
    location: 'https://inside.example/',
  }));
  const read = publicResources(resolve, transport);
  await expect(
    openPublicPage(read, 'https://public.example/short', new AbortController().signal),
  ).resolves.toEqual({ kind: 'denied' });
  expect(transport).toHaveBeenCalledTimes(1);
  expect(transport.mock.calls).toHaveLength(1);
  for (const url of [
    'http://127.1',
    'http://2130706433',
    'http://[::ffff:127.0.0.1]',
    'http://public.example:8888',
    'http://secret@public.example',
  ])
    expect(publicUrl(url)).toBeUndefined();
});

test('снова открывает конкретную страницу, выбирает текст и пропускает скрипты', async () => {
  let hour = 11;
  const read = publicResources(
    async () => [{ address: '93.184.216.34', family: 4 }],
    async (url, pinned) => {
      expect(pinned.address).toBe('93.184.216.34');
      if (url.pathname === '/short') return { kind: 'redirect', location: '/schedule' };
      return {
        kind: 'ok',
        url: url.href,
        type: 'text/html',
        body: Buffer.from('<script>bad()</script><p>Расписание музея: ' + hour + ':00</p>'),
      };
    },
  );
  for (const expected of [11, 13]) {
    hour = expected;
    const page = await openPublicPage(
      read,
      'https://public.example/short',
      new AbortController().signal,
    );
    expect(page).toMatchObject({ kind: 'ok', url: 'https://public.example/schedule' });
    if (page.kind !== 'ok') throw Error('Страница недоступна');
    expect(pageExcerpt(page.text, 'расписание музея')).toBe(
      'Расписание музея: ' + expected + ':00',
    );
  }
});

test('отмена прерывает ожидание DNS и передача сетевого запроса не начинается', async () => {
  const pending = Promise.withResolvers<readonly { address: string; family: number }[]>();
  const transport = vi.fn();
  const read = publicResources(() => pending.promise, transport);
  const controller = new AbortController();
  const page = openPublicPage(read, 'https://public.example/', controller.signal);
  controller.abort();
  await expect(page).resolves.toEqual({ kind: 'limit' });
  pending.resolve([{ address: '93.184.216.34', family: 4 }]);
  expect(transport).not.toHaveBeenCalled();
});

test('служебный переход Ozon сохраняет тот же артикул и sku, неизвестные параметры прерывают чтение', async () => {
  const { webSearch } = await import('../src/web-search/search');
  const url = 'https://www.ozon.ru/product/watch-42/?sku=2';
  for (const location of [
    url + '&__rr=1',
    url,
    url.replace('42', '43'),
    url.replace('sku=2', 'sku=3'),
    url.replace('?sku=2', ''),
    url.replace('www.ozon.ru', 'ozon.ru'),
    'https://market.yandex.ru/card/watch/42?sku=2',
    url + '&sku=3',
    url + '&next=foo',
    url + '&__rr=1&__rr=2',
    url + '&__rr=any',
    'https://127.0.0.1/product/watch-42/?sku=2',
  ]) {
    const transport = vi.fn(async (u: URL) =>
      u.href === url
        ? { kind: 'redirect' as const, location }
        : {
            kind: 'ok' as const,
            url: u.href,
            type: 'text/html',
            body: Buffer.from(
              '<h1>Часы</h1><p>Продавец: Магазин</p><p>Вариант: стандарт</p><p>Город: Москва</p><p>SKU: 2</p><p>100 ₽</p>',
            ),
          },
    );
    const resolve = vi.fn(async () => [{ address: '93.184.216.34', family: 4 }]);
    const session = webSearch({
      market: async () => [{ url, title: 'Часы', excerpt: '' }],
      read: publicResources(resolve, transport),
    })(new AbortController().signal, () => true);
    const result = await session.search({ kind: 'product', marketplace: 'ozon', query: 'часы' });
    if (location === url + '&__rr=1') {
      expect(transport).toHaveBeenCalledTimes(2);
      expect(result.found[0]?.offer).toMatchObject({ url, price: 100 });
    } else {
      expect(transport).toHaveBeenCalledTimes(1);
      expect(resolve).toHaveBeenCalledTimes(1);
      expect(result.found).toEqual([]);
      expect(
        result.round?.product?.failures.has(location.includes('127.0.0.1') ? 'denied' : 'redirect'),
      ).toBe(true);
    }
  }
});
