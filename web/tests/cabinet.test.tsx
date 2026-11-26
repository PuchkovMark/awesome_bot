// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Cabinet } from '../src/Cabinet';
import { createCabinetClient } from '../src/api';

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', (media: string) =>
    Object.assign(new EventTarget(), { media, matches: false }),
  );
});
afterEach(() => vi.unstubAllGlobals());

test.each(['http://localhost/', 'https://cabinet.example/auth/return'])(
  'возврат VK ID на %s очищает адрес и выдаёт один результат при повторном чтении',
  async (callback) => {
    const replace = vi.fn();
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ role: 'owner' }))
      .mockResolvedValueOnce(Response.json({ role: 'owner' }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const client = createCabinetClient(
      new URL(callback + '?state=test&code=private&device_id=device'),
      replace,
      vi.fn(),
      fetcher,
    );
    expect(replace).toHaveBeenCalledWith('/');
    expect(await Promise.all([client.load(), client.load()])).toEqual(['owner', 'owner']);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls[0]![0]).toBe('/api/auth/vk-id/finish');
    expect(await client.logout()).toBe('signin');
  },
);

test('кабинет показывает приглашение после ответа 401', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 401 })));
  const element = document.createElement('div');
  const root = createRoot(element);
  const client = createCabinetClient(new URL('http://localhost:5173'), vi.fn(), vi.fn());
  try {
    await act(async () => root.render(<Cabinet client={client} />));
    expect(element.textContent).toContain('аккаунт владельца');
  } finally {
    await act(async () => root.unmount());
  }
});

test('встроенный кабинет входит и выходит без cookie, повторный рендер не обменивает подпись ещё раз', async () => {
  const fetcher = vi.fn(async (url: RequestInfo | URL, options?: RequestInit) => {
    expect(options?.credentials).toBe('omit');
    const authorization = new Headers(options?.headers).get('authorization');
    if (url === '/api/auth/mini') {
      expect(authorization).toBeNull();
      expect(JSON.parse(String(options?.body))).toEqual({ launch: '?vk_app_id=42&sign=signed' });
      return Response.json({ token: 'ephemeral' });
    }
    expect(authorization).toBe('Bearer ephemeral');
    return url === '/api/logout'
      ? new Response(null, { status: 204 })
      : Response.json({ role: 'owner' });
  });
  const replace = vi.fn();
  const client = createCabinetClient(
    new URL('https://cabinet.example/?vk_app_id=42&sign=signed'),
    replace,
    vi.fn(),
    fetcher,
    true,
  );
  const element = document.createElement('div');
  const root = createRoot(element);
  try {
    await act(async () => root.render(<Cabinet client={client} />));
    await act(async () => root.render(<Cabinet client={client} />));
    expect(replace).toHaveBeenCalledWith('/mini');
    expect(element.textContent).toContain('Вы вошли как владелец');
    expect(await client.load()).toBe('owner');
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual(['/api/auth/mini', '/api/owner']);
    await act(async () => element.querySelector('button')!.click());
    expect(element.textContent).toContain('снова откройте');
    expect(element.querySelector('button')).toBeNull();
    expect(await client.read()).toBe('reopen');
    expect(fetcher).toHaveBeenCalledTimes(3);
  } finally {
    await act(async () => root.unmount());
  }
});

test('чужой аккаунт внутри VK видит отказ, после потери параметров предлагается заново открыть приложение', async () => {
  const fetcher = vi.fn().mockResolvedValue(Response.json({ error: 'forbidden' }, { status: 403 }));
  const embedded = createCabinetClient(
    new URL('https://cabinet.example/?sign=test'),
    vi.fn(),
    vi.fn(),
    fetcher,
    true,
  );
  expect(await embedded.load()).toBe('denied');
  expect(await embedded.signIn()).toBe('reopen');
  const reloaded = createCabinetClient(
    new URL('https://cabinet.example/mini'),
    vi.fn(),
    vi.fn(),
    fetcher,
  );
  expect(await reloaded.load()).toBe('reopen');
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(fetcher.mock.calls[0]![1]).toMatchObject({ credentials: 'omit' });
});

test('при ошибке адреса внутри VK кабинет показывает только адрес своей страницы', async () => {
  const address = new URL('/?vk_app_id=42&sign=test-signature', window.location.origin);
  const client = createCabinetClient(
    address,
    vi.fn(),
    vi.fn(),
    vi.fn().mockResolvedValue(Response.json({ error: 'wrong_origin' }, { status: 403 })),
    true,
  );
  const element = document.createElement('div');
  const root = createRoot(element);
  try {
    await act(async () => root.render(<Cabinet client={client} />));
    const status = element.querySelector('[role="status"]')?.textContent;
    expect(status).toContain(`Адрес кабинета внутри VK — ${address.origin}.`);
    expect(status).toContain('URL для разработки');
    expect(status).not.toContain('test-signature');
    expect(status).not.toContain('VK ID');
  } finally {
    await act(async () => root.unmount());
  }
});
