import { webFixture } from './helpers/web-cabinet';
import { issueSession } from '../backend/src/session';
import type { CabinetQuery } from '../src/contracts/cabinet-bot';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { join } from 'node:path';
import { test, expect, vi } from 'vitest';
import { cabinetBotClient } from '../backend/src/cabinet-bot';
import { cabinetQuery } from '../src/contracts/cabinet-bot';
import { fixture } from './helpers/application-response-fixture';
import { storageFixture } from './helpers/storage-fixture';
import { lifecycleBackend } from '../src/storage/lifecycle-store';

test('проверка старого контракта, совместимое расширение и потеря ответа на запись', async () => {
  const files = storageFixture();
  const path = join(files.directory, 'ipc');
  const read = { operation: 'chats' } as const;
  const change = {
    operation: 'set_chat_mode',
    chatId: 'vk:2000000011',
    generation: 1,
    mode: 'silent',
    requestId: 'once-1',
  } as const;
  let page: unknown = { ok: true, value: { chats: [] } };
  let version = 0;
  const changes: string[] = [];
  const server = createServer((req, res) => {
    if (req.method === 'GET') {
      res.end(
        JSON.stringify(
          version ? { ready: true, protocol: version } : { ok: false, error: 'invalid_request' },
        ),
      );
      return;
    }
    const chunks: Buffer[] = [];
    req.on('data', (b) => {
      chunks.push(b);
    });
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString());
      if (body.operation === 'set_chat_mode') {
        changes.push(body.requestId);
        res.destroy();
      } else if (body.operation === 'command_status') {
        res.end(
          JSON.stringify({
            ok: true,
            value: { state: changes.includes(body.requestId) ? 'done' : 'absent' },
          }),
        );
      } else res.end(JSON.stringify(page));
    });
  });
  server.listen(path);
  await once(server, 'listening');
  try {
    const client = cabinetBotClient(path);
    const owner = 'vk:73';
    expect(await client(owner, read)).toMatchObject({ ok: false, error: 'unavailable' });
    expect(await client(owner, change)).toMatchObject({ ok: false, error: 'not_sent' });
    page = { ok: true, value: { chats: [], next: null, day: 0, through: 1, additional: true } };
    expect(await client(owner, read)).toMatchObject({ ok: true, value: { chats: [] } });
    expect(await client.readiness()).toBe('compatible');
    expect(await client(owner, change)).toMatchObject({ ok: false, error: 'outcome_unknown' });
    const status = {
      operation: 'command_status',
      chatId: change.chatId,
      generation: change.generation,
      requestId: change.requestId,
    } as const;
    expect(await client(owner, status)).toMatchObject({ ok: true, value: { state: 'done' } });
    version = 7;
    expect(await client(owner, change)).toMatchObject({ ok: false, error: 'not_sent' });
    expect(changes).toEqual([change.requestId]);
    expect(cabinetQuery({ ...change, admin: true })).toBeUndefined();
    expect(cabinetQuery({ ...change, operation: 'other' })).toBeUndefined();
    page = { ok: false, error: 'внешнее сообщение' };
    expect(await client(owner, read)).toEqual({ ok: false, error: 'unavailable' });
  } finally {
    server.close();
    server.closeAllConnections();
    files.cleanup();
  }
});
test('совместимый сокет не даёт роли, запись проверяет текущее поколение', async () => {
  const files = storageFixture();
  const path = join(files.directory, 'ipc');
  vi.stubEnv('BOT_CABINET_SOCKET', path);
  const f = await fixture();
  try {
    const client = cabinetBotClient(path);
    const change = {
      operation: 'set_chat_mode',
      chatId: f.scope.chatId,
      generation: f.scope.generation,
      mode: 'silent',
      requestId: 'change-157',
    } as const;
    expect(await client.readiness()).toBe('ready');
    expect(await client('vk:41', change)).toMatchObject({ ok: false, error: 'forbidden' });
    const life = lifecycleBackend(f.storage);
    const next = life.ownerDecision(life.begin(f.scope.chatId), 'new');
    expect(next.generation).not.toBe(f.scope.generation);
    expect(await client('vk:73', change)).toMatchObject({ ok: false });
    expect((await f.storage.chats.get(next))?.responseMode).not.toBe('silent');
  } finally {
    vi.unstubAllEnvs();
    await f.close();
    files.cleanup();
  }
});

test('локальная карточка привязана к запросу и действующей сессии до HTTP-ответа', async () => {
  const f = storageFixture(),
    path = join(f.directory, 'ipc');
  const target = {
    chatId: 'vk:2000000041',
    generation: 2,
    role: 'creator',
    title: 'A',
    extra: true,
  };
  let chat = target;
  const seen = Promise.withResolvers<void>(),
    finish = Promise.withResolvers<void>();
  let hold = false;
  const server = createServer((req, res) => {
    req.resume();
    const send = () => res.end(JSON.stringify({ ok: true, value: { chat } }));
    if (hold) {
      seen.resolve();
      finish.promise.then(send).catch(() => res.destroy());
    } else send();
  });
  server.listen(path);
  await once(server, 'listening');
  const app = await webFixture({ cabinet: cabinetBotClient(path) });
  const token = issueSession('vk:23', 'mini', Date.now());
  app.store.finishMini('synthetic', Date.now() + 60000, token.record);
  const request = () =>
    fetch(app.base + '/api/cabinet', {
      method: 'POST',
      headers: {
        origin: app.config.origin,
        authorization: 'Bearer ' + token.token,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ operation: 'local_chat', chatId: target.chatId, generation: 2 }),
    });
  try {
    const response = await request();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ chat: target });
    for (chat of [
      { ...target, chatId: 'vk:2000000042', title: 'B' },
      { ...target, generation: 1 },
    ]) {
      const failure = await request();
      expect(failure.status).toBe(503);
      expect(await failure.json()).toEqual({ error: 'unavailable' });
    }
    chat = target;
    hold = true;
    const late = request();
    await seen.promise;
    app.store.revoke(token.record.hash, 'mini');
    finish.resolve();
    expect((await late).status).toBe(401);
  } finally {
    finish.resolve();
    await app.close();
    server.close();
    server.closeAllConnections();
    f.cleanup();
  }
});

test('ошибка любого обязательного поля отзывает подтверждение прежнего протокола', async () => {
  const f = storageFixture(),
    path = join(f.directory, 'ipc');
  const good = {
    chatId: 'vk:2000000009' as const,
    generation: 1,
    revision: 2,
    title: null,
    mode: 'normal',
    reason: null,
    platform: 'vk',
    kind: 'group',
    state: 'active',
    enabled: true,
    images: 0,
    web: 1,
    startedAt: null,
    extra: true,
  };
  let row: unknown = good;
  const server = createServer((req, res) => {
    req.resume();
    res.end(
      JSON.stringify(
        req.method === 'GET'
          ? { ok: false, error: 'invalid_request' }
          : { ok: true, value: { chats: [row], next: null, day: 1, through: 2 } },
      ),
    );
  });
  server.listen(path);
  await once(server, 'listening');
  const client = cabinetBotClient(path);
  const change = {
    operation: 'set_chat_enabled',
    chatId: good.chatId,
    generation: 1,
    enabled: false,
    requestId: 'change-1',
  } as const;
  try {
    for (const bad of [
      { images: '1' },
      { web: [] },
      { startedAt: {} },
      { mode: undefined },
      { mode: 'fake' },
      { reason: {} },
      { todayMessages: -1 },
      { images: 0.5 },
    ]) {
      row = good;
      expect((await client('vk:73', { operation: 'chats' })).ok).toBe(true);
      expect(await client.readiness()).toBe('compatible');
      row = { ...good, ...bad };
      expect(await client('vk:73', { operation: 'chats' })).toEqual({
        ok: false,
        error: 'unavailable',
      });
      expect(await client.readiness()).toBe('unknown');
      expect(await client('vk:73', change)).toEqual({ ok: false, error: 'not_sent' });
    }
  } finally {
    server.close();
    server.closeAllConnections();
    f.cleanup();
  }
});

test('разрыв после соединения и отказ до отправки для каждого вида изменения и статуса', async () => {
  const files = storageFixture(),
    path = join(files.directory, 'ipc');
  const target = { chatId: 'vk:2000000001', generation: 1, requestId: 'command-1' } as const;
  const reset = { ...target, revision: 1, ticket: 'ticket' };
  const changes: CabinetQuery[] = [
    { ...target, operation: 'set_budget', value: null, field: 'total' },
    { ...target, operation: 'continue_chat', revision: 1 },
    { ...target, operation: 'set_chat_mode', mode: 'normal' },
    { ...target, operation: 'set_chat_enabled', enabled: true },
    { ...target, revision: 1, operation: 'prepare_reset' },
    { ...reset, operation: 'show_reset' },
    { ...reset, operation: 'confirm_reset' },
    { ...reset, operation: 'cancel_reset' },
  ];
  const reads: CabinetQuery[] = [
    { operation: 'chats' },
    { ...target, operation: 'command_status' },
    { ...reset, operation: 'reset_status' },
  ];
  const client = cabinetBotClient(path);
  const server = createServer((req, res) =>
    req.method === 'GET' ? res.end(JSON.stringify({ ready: true, protocol: 1 })) : res.destroy(),
  );
  try {
    for (const online of [false, true]) {
      if (online) {
        server.listen(path);
        await once(server, 'listening');
      }
      for (const query of changes)
        expect(await client('vk:73', query)).toEqual({
          ok: false,
          error: online ? 'outcome_unknown' : 'not_sent',
        });
      for (const query of reads)
        expect(await client('vk:73', query)).toEqual({ ok: false, error: 'unavailable' });
    }
  } finally {
    server.close();
    server.closeAllConnections();
    files.cleanup();
  }
});
