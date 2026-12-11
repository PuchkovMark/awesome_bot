import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test } from 'vitest';
import { runBackup } from '../src/app/database-backup';
import { createLogger } from '../src/logger/index';
import { openStorage } from '../src/storage/index';
import { signedTestLaunch, webFixture } from './helpers/web-cabinet';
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

test('собранный API отзывает оба входа после восстановления БД бота и перезапуска, журнал содержит только исходы', async () => {
  const compiled = (file: string) => pathToFileURL(resolve('dist', file)).href;
  const { createWebServer }: typeof import('../src/web/server') = await import(
    compiled('web/server.js')
  );
  const { openWebAuthStore }: typeof import('../src/storage/web-auth-store') = await import(
    compiled('storage/web-auth-store.js')
  );
  const now = Date.UTC(2026, 10, 26, 12);
  const clock = () => now;
  const logs: string[] = [];
  const logger = createLogger({ destination: { write: (line: string) => logs.push(line) } });
  const fetcher: typeof fetch = async (url, init) => {
    if (String(url).endsWith('/oauth2/auth'))
      return Response.json({
        state: (init?.body as URLSearchParams).get('state'),
        access_token: 'synthetic-upstream-access',
      });
    return Response.json({ response: [{ id: 17 }] });
  };
  const f = await webFixture({ logger, fetcher, clock }, clock, {
    createWebServer,
    openWebAuthStore,
  });
  function post(path: string, body?: object, credentials: Record<string, string> = {}) {
    const init: RequestInit = {
      method: 'POST',
      headers: { origin: f.config.origin, 'content-type': 'application/json', ...credentials },
    };
    if (body) init.body = JSON.stringify(body);
    return fetch(f.base + path, init);
  }
  const owner = (headers: Record<string, string>) =>
    fetch(f.base + '/api/owner?synthetic-query-string', { headers });
  try {
    expect((await owner({})).status).toBe(401);
    const start = await post('/api/auth/vk-id/start');
    const { url } = (await start.json()) as { url: string };
    const state = new URL(url).searchParams.get('state')!;
    const binding = start.headers.get('set-cookie')!.split(';')[0]!;
    const finish = await post(
      '/api/auth/vk-id/finish',
      {
        code: 'synthetic-exchange-code',
        device_id: 'synthetic-device',
        state,
      },
      { cookie: binding },
    );
    expect(finish.status).toBe(200);
    const cookie = finish.headers.get('set-cookie')!.split(';')[0]!;
    const launch = signedTestLaunch(now);
    const mini = await post('/api/auth/mini', { launch });
    expect(mini.status).toBe(200);
    const { token } = (await mini.json()) as { token: string };
    const sessions: Record<string, string>[] = [{ cookie }, { authorization: 'Bearer ' + token }];
    for (const headers of sessions)
      expect(await (await owner(headers)).json()).toEqual({ role: 'owner' });

    const backup = { databasePath: join(f.dir, 'bot.sqlite'), messageRetentionDays: 30 };
    const bot = await openStorage(backup.databasePath);
    await bot.close();
    expect(await runBackup(backup, 'create', { now: clock })).toMatchObject({ ok: true });
    for (const headers of sessions)
      expect((await post('/api/logout', undefined, headers)).status).toBe(204);
    expect(await runBackup(backup, 'restore', { now: clock })).toMatchObject({ ok: true });
    await f.restart();
    for (const headers of sessions) expect((await owner(headers)).status).toBe(401);
    expect((await post('/api/auth/mini', { launch })).status).toBe(401);
    expect(
      (
        await post(
          '/api/auth/vk-id/finish',
          { state, code: 'synthetic-exchange-code', device_id: 'synthetic-device' },
          { cookie: binding },
        )
      ).status,
    ).toBe(401);

    const events = logs.map((line) => JSON.parse(line));
    expect(events.map((event) => event.operation)).toEqual(
      expect.arrayContaining(['owner', 'vk_start', 'vk_return', 'mini', 'logout']),
    );
    for (const event of events) {
      const keys = ['event', 'level', 'operation', 'status', 'time'];
      if (event.status >= 400) {
        expect(['sign_in_required', 'mini_already_used', 'invalid_login']).toContain(event.reason);
        keys.push('reason');
      }
      expect(Object.keys(event).sort()).toEqual(keys.sort());
    }
    for (const sensitive of [
      state,
      binding,
      cookie,
      token,
      launch,
      'synthetic-upstream-access',
      'synthetic-exchange-code',
      'synthetic-device',
      'synthetic-query-string',
    ]) {
      expect(logs.join('')).not.toContain(sensitive);
    }
  } finally {
    await f.close();
  }
});
