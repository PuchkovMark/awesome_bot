import { expect, test } from 'vitest';
import { webFixture } from './helpers/web-cabinet';
import { issueSession, sessionCookie } from '../src/web/session';

test('прямой запрос закрыт, доступ и выход проверяются сервером', async () => {
  const f = await webFixture();
  try {
    const owner = () => fetch(f.base + '/api/owner');
    const clean = await owner();
    expect(clean.status).toBe(401);
    expect(clean.headers.get('cache-control')).toBe('no-store');
    expect(await clean.json()).toEqual({ error: 'sign_in_required' });
    const session = issueSession('vk:17', 'browser', Date.now());
    f.store.begin('state', 'binding', 'proof', Date.now() + 300_000);
    f.store.finishBrowser('state', 'binding', session.record);
    const headers = { cookie: sessionCookie + '=' + session.token };
    const read = () => fetch(f.base + '/api/owner', { headers });
    expect(await (await read()).json()).toEqual({ role: 'owner' });
    f.config.ownerId = 'vk:18';
    expect((await read()).status).toBe(403);
    f.config.ownerId = 'vk:17';
    const logout = (origin: string) =>
      fetch(f.base + '/api/logout', { method: 'POST', headers: { ...headers, origin } });
    expect((await logout('https://other.example')).status).toBe(403);
    expect((await read()).status).toBe(200);
    expect((await logout(f.config.origin)).status).toBe(204);
    expect((await logout(f.config.origin)).status).toBe(204);
    expect((await read()).status).toBe(401);
  } finally {
    await f.close();
  }
});
