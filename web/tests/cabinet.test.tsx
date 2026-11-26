// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, test, vi } from 'vitest';
import { Cabinet } from '../src/Cabinet';
import { createCabinetClient } from '../src/api';

afterEach(() => vi.unstubAllGlobals());

test('возврат VK ID очищает адрес и выдаёт один результат при повторном чтении', async () => {
  const replace = vi.fn();
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ role: 'owner' }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  const client = createCabinetClient(
    new URL('https://cabinet.example/auth/return?state=test&code=private&device_id=device'),
    replace,
    vi.fn(),
    fetcher,
  );
  expect(replace).toHaveBeenCalledWith('/');
  expect(await Promise.all([client.load(), client.load()])).toEqual(['owner', 'owner']);
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(fetcher.mock.calls[0]![0]).toBe('/api/auth/vk-id/finish');
  expect(await client.logout()).toBe('signin');
});

test('кабинет показывает приглашение после ответа 401', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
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
