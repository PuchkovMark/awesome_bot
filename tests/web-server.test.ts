import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { expect, test } from 'vitest';
import { loadWebConfig } from '../src/config/application';
import { createWebServer } from '../src/web/server';

test('отдельный локальный API закрывает прямой запрос без сессии', async () => {
  const config = loadWebConfig({ env: { BOT_OWNER_ID: 'vk:17' }, readFile: () => '' });
  expect(config.origin).toBe('http://localhost:5173');
  const server = createWebServer();
  server.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const response = await fetch(
      `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/owner`,
    );
    expect(response.status).toBe(401);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ error: 'sign_in_required' });
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
  }
});
