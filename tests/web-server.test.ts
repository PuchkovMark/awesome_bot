import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test } from 'vitest';
import { runBackup } from '../src/app/database-backup';
import { cabinetOperations } from '../src/app/cabinet-bot';
import { createAuthorizationService } from '../src/core/authorization/service';
import { lifecycleBackend } from '../src/storage/lifecycle-store';
import { scopeFor } from './helpers/connection-scope';
import { createLogger } from '../src/logger/index';
import { openStorage } from '../src/storage/index';
import { signedTestLaunch, webFixture } from './helpers/web-cabinet';
import { issueSession, sessionCookie } from '../backend/src/session';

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
  const compiled = (file: string) => pathToFileURL(resolve('backend/dist', file)).href;
  const { createWebServer }: typeof import('../backend/src/server') = await import(
    compiled('server.js')
  );
  const { openWebAuthStore }: typeof import('../backend/src/web-auth-store') = await import(
    compiled('web-auth-store.js')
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

test('локальная роль в VK ID и Mini Apps выдаёт только свои беседы и заново проверяется после отзыва', async () => {
  const now = Date.now();
  const storage = await openStorage(':memory:');
  const actor = 'vk:23';
  const ownerId = 'vk:17';
  const creatorChat = scopeFor(storage, 'vk:2000000008');
  const adminChat = scopeFor(storage, 'vk:2000000009');
  const otherChat = scopeFor(storage, 'vk:2000000010');
  const life = lifecycleBackend(storage);
  for (const scope of [creatorChat, adminChat, otherChat]) {
    await storage.chats.create(scope, { enabled: true, responseMode: 'normal', createdAt: now });
  }
  for (const [scope, basis] of [
    [creatorChat, 'creator'],
    [adminChat, 'explicit'],
  ] as const) {
    life.transaction(scope, (db) =>
      db
        .prepare('INSERT INTO bot_admin_grants(chat_id,user_id,basis,granted_at) VALUES(?,?,?,?)')
        .run(scope.chatId, actor, basis, now),
    );
  }
  const revoke = (scope: typeof adminChat) =>
    life.transaction(scope, (db) =>
      db
        .prepare('DELETE FROM bot_admin_grants WHERE chat_id=? AND user_id=?')
        .run(scope.chatId, actor),
    );
  const authorization = await createAuthorizationService({
    store: storage.authorization,
    config: { ownerId, reasonMaxLength: 100, reasonRetentionDays: 5 },
  });
  const fetching = Promise.withResolvers<void>(),
    titles = Promise.withResolvers<ReadonlyMap<typeof adminChat.chatId, string>>();
  let waitForTitle = false;
  const f = await webFixture({
    clock: () => now,
    fetcher: async (input, init) =>
      String(input).endsWith('/oauth2/auth')
        ? Response.json({
            state: (init!.body as URLSearchParams).get('state'),
            access_token: 'test',
          })
        : Response.json({ response: [{ id: 23 }] }),
    cabinet: cabinetOperations({
      storage,
      ownerId,
      authorization,
      chatTitles: async () => {
        if (!waitForTitle) return new Map();
        fetching.resolve();
        return titles.promise;
      },
      group: () => true,
      clock: () => now,
    }),
  });
  try {
    const post = (path: string, body?: object, headers: Record<string, string> = {}) =>
      fetch(f.base + path, {
        method: 'POST',
        headers: { origin: f.config.origin, 'content-type': 'application/json', ...headers },
        ...(body && { body: JSON.stringify(body) }),
      });
    const start = await post('/api/auth/vk-id/start');
    const binding = start.headers.get('set-cookie')!.split(';')[0]!;
    const { url } = (await start.json()) as { url: string };
    const state = new URL(url).searchParams.get('state');
    const finish = await post(
      '/api/auth/vk-id/finish',
      { code: 'test', state, device_id: 'phone' },
      { cookie: binding },
    );
    expect(await finish.json()).toMatchObject({ role: 'local' });
    const cookie = finish.headers.get('set-cookie')!.split(';')[0]!;
    const mini = await post('/api/auth/mini', {
      launch: signedTestLaunch(now, { vk_user_id: '23' }),
    });
    expect(mini.status).toBe(200);
    const { token: bearer } = (await mini.json()) as { token: string };
    const sessions: Record<string, string>[] = [{ cookie }, { authorization: 'Bearer ' + bearer }];
    const report = (scope: typeof adminChat, headers: Record<string, string>, view = 'local') =>
      post(
        '/api/cabinet',
        {
          operation: 'members',
          chatId: scope.chatId,
          generation: scope.generation,
          period: 'today',
          view,
        },
        headers,
      );
    for (const headers of sessions) {
      expect(await (await fetch(f.base + '/api/access', { headers })).json()).toEqual({
        role: 'local',
      });
      expect((await fetch(f.base + '/api/owner', { headers })).status).toBe(403);
      expect((await post('/api/cabinet', { operation: 'chats' }, headers)).status).toBe(403);
      expect((await report(adminChat, headers, 'owner')).status).toBe(403);
      const controls = {
        operation: 'owner_controls',
        chatId: adminChat.chatId,
        generation: adminChat.generation,
      };
      expect((await post('/api/cabinet', controls, headers)).status).toBe(403);
      expect((await post('/api/cabinet', { ...controls, actor: ownerId }, headers)).status).toBe(
        400,
      );
      expect((await post('/api/cabinet', { ...controls, view: 'owner' }, headers)).status).toBe(
        400,
      );
      expect((await post('/api/cabinet', controls)).status).toBe(401);
      expect((await report(otherChat, headers)).status).toBe(403);
      for (const section of ['activity', 'tokens']) {
        const local = {
          operation: 'local_report',
          section,
          period: 'today',
          chatId: adminChat.chatId,
          generation: adminChat.generation,
        };
        for (const scope of [adminChat, creatorChat]) {
          const response = await post(
            '/api/cabinet',
            { ...local, chatId: scope.chatId, generation: scope.generation },
            headers,
          );
          expect(response.status).toBe(200);
          const result = await response.json();
          expect(result).toMatchObject({ section, report: { period: 'today' } });
          expect(result).not.toHaveProperty(
            section === 'activity' ? 'report.split' : 'report.operations',
          );
        }
        expect(
          (await post('/api/cabinet', { ...local, chatId: otherChat.chatId }, headers)).status,
        ).toBe(403);
        expect((await post('/api/cabinet', { ...local, generation: 999 }, headers)).status).toBe(
          403,
        );
        expect(
          (
            await post(
              '/api/cabinet',
              { operation: 'budget', chatId: adminChat.chatId, generation: adminChat.generation },
              headers,
            )
          ).status,
        ).toBe(403);
      }
      for (const scope of [creatorChat, adminChat]) {
        expect(await (await report(scope, headers)).json()).toMatchObject({
          period: 'today',
          members: [],
        });
      }
      expect(
        await (await post('/api/cabinet', { operation: 'member_chats' }, headers)).json(),
      ).toMatchObject({
        chats: [
          { chatId: creatorChat.chatId, role: 'creator' },
          { chatId: adminChat.chatId, role: 'admin' },
        ],
      });
    }
    waitForTitle = true;
    const card = post(
      '/api/cabinet',
      { operation: 'local_chat', chatId: adminChat.chatId, generation: adminChat.generation },
      sessions[0]!,
    );
    await fetching.promise;
    revoke(adminChat);
    titles.resolve(new Map([[adminChat.chatId, 'закрыто']]));
    expect((await card).status).toBe(403);
    for (const headers of sessions) {
      expect((await report(adminChat, headers)).status).toBe(403);
      expect((await report(creatorChat, headers)).status).toBe(200);
    }
    revoke(creatorChat);
    for (const headers of sessions) {
      expect((await fetch(f.base + '/api/access', { headers })).status).toBe(403);
      expect((await report(creatorChat, headers)).status).toBe(403);
    }
  } finally {
    await f.close();
    await storage.close();
  }
});

test('тестовое размещение Mini Apps допускает только свой origin и токен встроенного входа', async () => {
  const f = await webFixture();
  try {
    const origin = 'https://stage-app42-example.pages.vk-apps.ru';
    f.config.miniOrigin = origin;
    const dev = 'https://dev-hosted.example';
    f.config.miniDevOrigin = dev;
    const transport = await fetch(f.base + '/mini/transport');
    expect(transport.headers.get('referrer-policy')).toBe('no-referrer');
    expect(await transport.text()).toContain(JSON.stringify(origin));
    const preflight = await fetch(f.base + '/api/auth/mini', {
      method: 'OPTIONS',
      headers: { origin },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-origin')).toBe(origin);
    const now = Date.now();
    const exchange = (from: string, extra: Record<string, string> = {}) =>
      fetch(f.base + '/api/auth/mini', {
        method: 'POST',
        headers: { origin: from, 'content-type': 'application/json', ...extra },
        body: JSON.stringify({ launch: signedTestLaunch(from === dev ? now - 2000 : now) }),
      });
    const devAuth = await exchange(dev);
    expect(devAuth.status).toBe(200);
    expect(devAuth.headers.get('access-control-allow-origin')).toBe(dev);
    expect(await fetch(f.base + '/mini/transport').then((r) => r.text())).toContain(
      JSON.stringify([origin, dev]),
    );
    expect((await exchange('https://other.example')).status).toBe(403);
    expect((await exchange(origin, { cookie: 'test=1' })).status).toBe(403);
    expect(
      (await fetch(f.base + '/api/auth/vk-id/start', { method: 'POST', headers: { origin } }))
        .status,
    ).toBe(403);
    expect((await fetch(f.base + '/api/access', { headers: { origin } })).status).toBe(401);
    const auth = await exchange(origin);
    expect(auth.status).toBe(200);
    const { token } = (await auth.json()) as { token: string };
    const headers = { origin, authorization: 'Bearer ' + token };
    const read = () => fetch(f.base + '/api/access', { headers });
    expect(await (await read()).json()).toEqual({ role: 'owner' });
    const logout = await fetch(f.base + '/api/logout', { method: 'POST', headers });
    expect(logout.status).toBe(204);
    expect(logout.headers.get('access-control-allow-origin')).toBe(origin);
    expect((await read()).status).toBe(401);
  } finally {
    await f.close();
  }
});

test('отказ внешнего обработчика не раскрывает ошибку и не начинает второй ответ', async () => {
  const { requestListener } = await import('../src/http/request-listener');
  const { createServer } = await import('node:http');
  const calls: string[] = [];
  const server = createServer(
    requestListener(async (req, res) => {
      calls.push(req.url!);
      if (req.url === '/sent') res.end('ok');
      throw Error('SECRET');
    }),
  );
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw Error();
    const url = 'http://127.0.0.1:' + address.port;
    const failed = await fetch(url + '/failed');
    expect(failed.status).toBe(500);
    expect(await failed.text()).toBe('');
    expect(await (await fetch(url + '/sent')).text()).toBe('ok');
    expect(calls).toEqual(['/failed', '/sent']);
  } finally {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  }
});
