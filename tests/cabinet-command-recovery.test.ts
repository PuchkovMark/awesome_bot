import { createLifecycleService } from '../src/core/lifecycle/service';
import { lifecycleBackend } from '../src/storage/lifecycle-store';
import { expect, test } from 'vitest';
import { join } from 'node:path';
import { cabinetBotClient } from '../backend/src/cabinet-bot';
import { issueSession, sessionCookie } from '../backend/src/session';
import { commandExecution } from '../src/app/cabinet-command-execution';
import { cabinetOperations, startCabinetSocket } from '../src/app/cabinet-bot';
import { createAuthorizationService } from '../src/core/authorization/service';
import { ownerCommandsStore } from '../src/storage/owner-command-store';
import { queueBackend } from '../src/storage/queue-registry';
import type { Storage } from '../src/storage/index';
import { openStorage, scopeFor } from './helpers/connection-scope';
import { storageFixture } from './helpers/storage-fixture';
import { webFixture } from './helpers/web-cabinet';

const ownerId = 'vk:17';
async function bot(storage: Storage, token: string) {
  const queue = queueBackend(storage);
  const execution = commandExecution(storage, () => {
    queue.check(token);
    return true;
  });
  const authorization = await createAuthorizationService({
    store: storage.authorization,
    config: { ownerId, reasonMaxLength: 256, reasonRetentionDays: 30 },
  });
  return cabinetOperations({
    storage,
    ownerId,
    authorization,
    group: () => true,
    execution,
    clock: () => Date.UTC(2026, 11, 21),
  });
}

test('передача очереди между двумя соединениями откатывает позднюю запись и сохраняет ключ', async () => {
  const f = storageFixture();
  const a = await openStorage(f.path),
    b = await openStorage(f.path);
  try {
    const { chatId, generation } = scopeFor(a, 'vk:2000000001');
    const scope = { chatId, generation },
      requestId = 'change-77';
    const query = {
      ...scope,
      operation: 'set_budget',
      expected: null,
      requestId,
      field: 'total',
      value: 77,
    } as const;
    const status = { ...scope, operation: 'command_status', requestId } as const;
    const read = { ...scope, operation: 'budget' } as const;
    const old = await bot(a, 'first'),
      current = await bot(b, 'second');
    queueBackend(a).acquire('first', 60000, 10);
    const before = await old(ownerId, read);
    expect(before.ok).toBe(true);
    const pending = old(ownerId, query);
    const same = old(ownerId, query);
    const active = old(ownerId, status);
    const conflict = old(ownerId, { ...query, value: 78 });
    queueBackend(a).release('first');
    queueBackend(b).acquire('second', 60000, 10);
    expect(await active).toMatchObject({ value: { state: 'working' } });
    expect(await conflict).toEqual({ ok: false, error: 'invalid_request' });
    expect(await pending).toEqual({ ok: false, error: 'outcome_unknown' });
    expect(await same).toEqual(await pending);
    expect(await old(ownerId, status)).toEqual({ ok: false, error: 'unavailable' });
    expect(await current(ownerId, status)).toMatchObject({ value: { state: 'interrupted' } });
    expect(await current(ownerId, read)).toEqual(before);
    expect(await current('vk:41', query)).toEqual({ ok: false, error: 'forbidden' });
    expect(await current(ownerId, { ...query, value: 78 })).toEqual({
      ok: false,
      error: 'invalid_request',
    });
    const [one, two] = await Promise.all([current(ownerId, query), current(ownerId, query)]);
    expect(one).toMatchObject({ value: { state: 'done' } });
    expect(two).toEqual(one);
    expect(await current(ownerId, read)).toMatchObject({ value: { total: { limit: '77' } } });
    expect(await current(ownerId, status)).toEqual(one);
  } finally {
    await a.close();
    await b.close();
    f.cleanup();
  }
});

test('после открытия БД и сокета обе сессии сверяют старый ключ без повторной записи', async () => {
  const f = storageFixture(),
    path = join(f.directory, 'ipc');
  let db = await openStorage(f.path);
  const app = await webFixture({ cabinet: cabinetBotClient(path) });
  let stop: (() => Promise<void>) | undefined;
  try {
    const { chatId, generation } = scopeFor(db, 'vk:2000000001');
    const target = { chatId, generation };
    const other = scopeFor(db, 'vk:2000000002');
    const change = {
      ...target,
      operation: 'set_budget',
      expected: null,
      field: 'total',
      value: 77,
      requestId: 'change-77',
    } as const;
    const read = { ...target, operation: 'budget' } as const;
    const status = { ...target, operation: 'command_status', requestId: change.requestId };
    const sessions = [
      issueSession(ownerId, 'browser', Date.now()),
      issueSession(ownerId, 'mini', Date.now()),
    ] as const;
    app.store.begin('state', 'binding', 'proof', Date.now() + 60000);
    app.store.finishBrowser('state', 'binding', sessions[0].record);
    app.store.finishMini('synthetic', Date.now() + 60000, sessions[1].record);
    const request = async (query: object, mini = false) => {
      const headers = new Headers({
        'Content-Type': 'application/json',
        origin: app.config.origin,
      });
      if (mini) headers.set('authorization', 'Bearer ' + sessions[1].token);
      else headers.set('cookie', sessionCookie + '=' + sessions[0].token);
      const res = await fetch(app.base + '/api/cabinet', {
        method: 'POST',
        headers,
        body: JSON.stringify(query),
      });
      return res.json();
    };
    const start = async () => {
      queueBackend(db).acquire('only', 60000, 10);
      stop = await startCabinetSocket(path, await bot(db, 'only'));
    };
    const restart = async () => {
      await stop?.();
      queueBackend(db).release('only');
      await db.close();
      db = await openStorage(f.path);
      await start();
    };
    await start();
    const before = await request(read);
    const neighbor = { ...read, chatId: other.chatId, generation: other.generation };
    const untouched = await request(neighbor);
    expect(await request(status)).toEqual({ state: 'absent' });
    ownerCommandsStore(db).claim(ownerId, { ...change, requestId: 'web-' + change.requestId });
    await restart();
    for (const mini of [false, true]) {
      expect(await request(status, mini)).toEqual({ state: 'interrupted' });
      expect(await request(read, mini)).toEqual(before);
    }
    expect(await request(change, true)).toEqual({ state: 'done' });
    await restart();
    for (const mini of [false, true]) {
      expect(await request(status, mini)).toEqual({ state: 'done' });
      const now = await request(read, mini);
      expect(now).toMatchObject({ total: { limit: '77', confirmed: '0', reserved: '0' } });
      if (!before || typeof before !== 'object' || !('initiative' in before))
        throw Error('Нет исходного бюджета');
      expect(now).toMatchObject({ initiative: before.initiative });
      expect(await request(neighbor, mini)).toEqual(untouched);
    }
  } finally {
    await stop?.();
    await app.close();
    await db.close();
    f.cleanup();
  }
});

test('потеря ответа на решение после записи, сверка только из исходной сессии', async () => {
  const files = storageFixture(),
    path = join(files.directory, 'reset');
  const storage = await openStorage(files.path);
  const authorization = await createAuthorizationService({
    store: storage.authorization,
    config: { ownerId, reasonMaxLength: 256, reasonRetentionDays: 30 },
  });
  const lifecycle = createLifecycleService({
    storage,
    ownerId,
    source: {
      async observe() {
        return { confidence: 'confirmed', bot: 'present' };
      },
    },
  });
  const life = lifecycleBackend(storage);
  const stop = await startCabinetSocket(
    path,
    cabinetOperations({ storage, ownerId, authorization, group: () => true, lifecycle }),
  );
  const call = cabinetBotClient(path);
  let decisions = 0;
  const app = await webFixture({
    cabinet: async (actor, query, binding, signal) => {
      const result = await call(actor, query, binding, signal);
      if (
        (query.operation === 'confirm_reset' || query.operation === 'cancel_reset') &&
        result.ok
      ) {
        decisions++;
        return { ok: false, error: 'outcome_unknown' };
      }
      return result;
    },
  });
  try {
    const { chatId, generation } = scopeFor(storage, 'vk:2000000001');
    const neighbor = scopeFor(storage, 'vk:2000000002');
    await storage.chats.create(neighbor, {
      responseMode: 'normal',
      enabled: true,
      createdAt: Date.now(),
    });
    life.apply(life.begin(chatId), { confidence: 'uncertain', bot: 'unknown' }, 'first_seen');
    const { revision } = life.pausedConnections('vk').find((r) => r.chatId === chatId)!;
    const browser = issueSession(ownerId, 'browser', Date.now()),
      mini = issueSession(ownerId, 'mini', Date.now()),
      local = issueSession('vk:41', 'mini', Date.now());
    app.store.begin('state', 'binding', 'proof', Date.now() + 60_000);
    app.store.finishBrowser('state', 'binding', browser.record);
    app.store.finishMini('mini', Date.now() + 60_000, mini.record);
    app.store.finishMini('local', Date.now() + 60_000, local.record);
    const web = { cookie: sessionCookie + '=' + browser.token },
      mobile = { authorization: 'Bearer ' + mini.token };
    const request = (body: object, headers: Record<string, string>) =>
      fetch(app.base + '/api/cabinet', {
        method: 'POST',
        headers: { ...headers, origin: app.config.origin, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    for (const confirm of [false, true]) {
      const session = confirm ? mobile : web;
      const q = { chatId, generation, revision, requestId: confirm ? 'change' : 'keep' };
      const card = await (await request({ ...q, operation: 'prepare_reset' }, session)).json();
      if (!card || typeof card !== 'object' || !('ticket' in card)) throw Error('Нет билета');
      const selected = { ...q, ticket: card.ticket };
      expect((await request({ ...selected, operation: 'show_reset' }, session)).status).toBe(200);
      expect(
        (
          await request(
            { ...selected, operation: confirm ? 'confirm_reset' : 'cancel_reset' },
            session,
          )
        ).status,
      ).toBe(503);
      const status = { ...selected, operation: 'reset_status' };
      expect((await request(status, confirm ? web : mobile)).status).toBe(409);
      expect((await request(status, { authorization: 'Bearer ' + local.token })).status).toBe(403);
      const actual = life.begin(chatId).expected.generation;
      if (confirm) expect(actual).toBeGreaterThan(generation);
      else
        expect(life.pausedConnections('vk')).toContainEqual(
          expect.objectContaining({ chatId, generation, revision }),
        );
      for (let i = 0; i < 2; i++)
        expect(await (await request(status, session)).json()).toMatchObject({
          state: confirm ? 'confirmed' : 'cancelled',
        });
      expect(life.begin(chatId).expected.generation).toBe(actual);
      expect(life.current(neighbor.chatId).generation).toBe(neighbor.generation);
    }
    expect(decisions).toBe(2);
  } finally {
    await app.close();
    await stop();
    await storage.close();
    files.cleanup();
  }
});
