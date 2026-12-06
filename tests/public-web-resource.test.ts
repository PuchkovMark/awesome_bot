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
