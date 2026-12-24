import { dirname, join } from 'node:path';
import { validRefresh } from '../src/contracts/cabinet-refresh';
import { expect, test } from 'vitest';
import { cabinetOperations, startCabinetSocket } from '../src/app/cabinet-bot';
import { cabinetQuery, type CabinetQuery } from '../src/contracts/cabinet-bot';
import type { CabinetLiveSnapshot, CabinetWatch } from '../src/contracts/cabinet-live';
import { createAuthorizationService } from '../src/core/authorization/service';
import { lifecycleBackend } from '../src/storage/lifecycle-store';
import { issueSession } from '../backend/src/session';
import { cabinetBotClient } from '../backend/src/cabinet-bot';
import { openStorage, scopeFor } from './helpers/connection-scope';
import { admin, alice, group, profileFixture } from './helpers/profile-fact-fixture';
import { webFixture } from './helpers/web-cabinet';

test('изменение будит только разрешённую область, после записи и с повторной проверкой сессии и прав', async () => {
  const storage = await openStorage(':memory:'),
    ownerId = 'vk:17',
    admin = 'vk:41';
  const authorization = await createAuthorizationService({
    store: storage.authorization,
    config: { ownerId, reasonMaxLength: 256, reasonRetentionDays: 30 },
  });
  const at = Date.now();
  const call = cabinetOperations({
    storage,
    ownerId,
    authorization,
    group: (id) => id.startsWith('vk:200000'),
    clock: () => at,
  });
  const a = scopeFor(storage, 'vk:2000000001'),
    b = scopeFor(storage, 'vk:2000000002');
  const app = await webFixture({ cabinet: call });
  try {
    for (const scope of [a, b])
      await storage.chats.create(scope, {
        enabled: true,
        responseMode: 'normal',
        createdAt: at - 1000,
      });
    const db = lifecycleBackend(storage).transaction(a, (db) => db);
    db.prepare(
      "INSERT INTO bot_admin_grants(chat_id,user_id,basis,granted_at) VALUES(?,?,'explicit',?)",
    ).run(a.chatId, admin, at);
    const scope = {
      operation: 'watch',
      view: 'local',
      chatId: a.chatId,
      generation: a.generation,
    } as const;
    const list = { operation: 'watch', view: 'local' } as const;
    const snapshot = async (q: CabinetWatch) => {
      const result = await call(admin, q);
      if (!result.ok || !('cursor' in result.value)) throw new Error('ожидалась версия');
      return result.value;
    };
    const write = (target: typeof a, id: string, bot = false) =>
      storage.messages.append(target, {
        chatId: target.chatId,
        messageId: id,
        userId: admin,
        role: bot ? 'assistant' : 'user',
        authorName: 'Участник',
        senderBot: bot,
        timestamp: at,
        text: 'Пример',
      });
    const members = { ...scope, topic: 'members' } as const;
    const access = { ...scope, topic: 'access' } as const;
    const original = await snapshot(members);
    const rights = await snapshot(access);
    expect(cabinetQuery(members)).toEqual(members);
    expect(validRefresh('members', original)).toBe(true);
    expect(
      validRefresh('members', {
        ...original,
        changes: { ...original.changes, mine: original.cursor },
      }),
    ).toBe(false);
    expect(Object.keys(rights.changes)).toEqual(['settings']);
    expect((await snapshot({ ...list, topic: 'list' })).changes).not.toHaveProperty('mine');
    for (const topic of ['unknown', 'budget', 'list', 'mine', 'diagnostics'])
      expect(cabinetQuery({ ...scope, topic })).toBeUndefined();
    expect((await call(ownerId, { ...scope, view: 'owner', topic: 'budget' })).ok).toBe(true);
    expect((await call(admin, { ...members, generation: 99 })).ok).toBe(false);
    const before = await snapshot(scope),
      lists = await snapshot(list);
    expect(before.changes).not.toHaveProperty('budget');
    expect(await call(admin, { ...scope, view: 'owner' })).toEqual({
      ok: false,
      error: 'forbidden',
    });
    expect(await call(admin, { ...scope, chatId: b.chatId, generation: b.generation })).toEqual({
      ok: false,
      error: 'forbidden',
    });
    await write(b, '1');
    await write(a, '1', true);
    expect(await snapshot(access)).toEqual(rights);
    expect(await snapshot(members)).toEqual(original);
    expect(await snapshot(scope)).toEqual(before);
    expect(await snapshot(list)).toEqual(lists);
    expect(() =>
      db.transaction(() => {
        db.prepare("INSERT INTO participant_movements VALUES(?,?,?,'joined',?,?,1)").run(
          a.chatId,
          a.generation,
          admin,
          at,
          at,
        );
        throw new Error('откат');
      })(),
    ).toThrow('откат');
    expect(await snapshot(scope)).toEqual(before);
    const token = issueSession(admin, 'mini', Date.now());
    app.store.finishMini('fixture', Date.now() + 60_000, token.record);
    const post = (q: CabinetWatch) =>
      fetch(app.base + '/api/cabinet', {
        method: 'POST',
        headers: {
          origin: app.config.origin,
          'Content-Type': 'application/json',
          authorization: 'Bearer ' + token.token,
        },
        body: JSON.stringify(q),
      });
    expect((await post({ ...scope, view: 'owner' })).status).toBe(403);
    const waiting = post({ ...scope, cursor: before.cursor });
    const msg = await write(a, '2');
    const response = await waiting;
    expect(response.status).toBe(200);
    const after = (await response.json()) as CabinetLiveSnapshot;
    expect(after.changes.messages).not.toEqual(before.changes.messages);
    expect(after.changes.participants).not.toEqual(before.changes.participants);
    expect(after.changes.movements).toEqual(before.changes.movements);
    expect((await snapshot(list)).cursor).not.toBe(lists.cursor);
    expect(await call(admin, { operation: 'member_chats' })).toMatchObject({
      value: { chats: [{ todayMessages: 1 }] },
    });
    db.prepare('INSERT INTO participant_requests VALUES(?,?,?,?,?)').run(
      a.chatId,
      a.generation,
      msg.id,
      admin,
      at,
    );
    const request = await snapshot(scope);
    expect(request.changes.messages).toBe(after.changes.messages);
    expect(request.changes.participants).not.toBe(after.changes.participants);
    const roleWait = post({ ...scope, cursor: request.cursor });
    await new Promise((resolve) => {
      setTimeout(resolve, 30);
    });
    db.prepare('DELETE FROM bot_admin_grants WHERE chat_id=? AND user_id=?').run(a.chatId, admin);
    expect((await roleWait).status).toBe(403);
    const empty = await snapshot(list);
    const signout = post({ ...list, cursor: empty.cursor });
    await new Promise((resolve) => {
      setTimeout(resolve, 30);
    });
    app.store.revoke(token.record.hash, 'mini');
    db.prepare(
      "INSERT INTO bot_admin_grants(chat_id,user_id,basis,granted_at) VALUES(?,?,'explicit',?)",
    ).run(a.chatId, admin, at);
    expect((await signout).status).toBe(401);
    const cancel = new AbortController();
    const cancelled = call(
      admin,
      { ...list, cursor: (await snapshot(list)).cursor },
      undefined,
      cancel.signal,
    );
    cancel.abort();
    expect(await cancelled).toEqual({ ok: false, error: 'unavailable' });
    expect(cabinetQuery({ ...scope, cursor: 'x'.repeat(100) })).toBeUndefined();
    expect(cabinetQuery({ ...list, chatId: a.chatId })).toBeUndefined();
    expect(cabinetQuery({ ...scope, user: ownerId })).toBeUndefined();
  } finally {
    await app.close();
    authorization.dispose();
    await storage.close();
  }
});

test('уход со вкладки отменяет ожидание через сокет, возврат сверяет показания и действующие права', async () => {
  const f = await profileFixture();
  const socket = join(dirname(f.path), 'cabinet.sock');
  const web = await webFixture({ cabinet: cabinetBotClient(socket) });
  const now = Date.now();
  const session = issueSession(admin, 'mini', now);
  const post = (query: CabinetQuery, signal?: AbortSignal) =>
    fetch(web.base + '/api/cabinet', {
      method: 'POST',
      headers: {
        origin: web.config.origin,
        'Content-Type': 'application/json',
        authorization: 'Bearer ' + session.token,
      },
      body: JSON.stringify(query),
      signal: signal ?? null,
    });
  const operations = () =>
    cabinetOperations({
      storage: f.storage,
      authorization: f.auth,
      ownerId: 'vk:17',
      group: (id) => id === group,
      clock: () => now,
    });
  let stop: (() => Promise<void>) | undefined;
  try {
    const scope = await f.chat();
    await f.storage.authorization.transaction(scope, (tx) =>
      tx.grant({ userId: admin, basis: 'explicit', grantedAt: now, grantedBy: 'vk:17' }),
    );
    web.store.finishMini('test', now + 60_000, session.record);
    const target = { view: 'local', chatId: group, generation: scope.generation } as const;
    const watch = { ...target, operation: 'watch', topic: 'members' } as const;
    const member = { ...target, user: alice, period: 'year', offset: 0 } as const;
    const check = { ...member, operation: 'member_check' } as const;
    const started = Promise.withResolvers<void>();
    const cancelled = Promise.withResolvers<void>();
    const read = operations();
    stop = await startCabinetSocket(socket, (actor, query, binding, signal) => {
      if (query.operation === 'watch' && query.cursor) {
        signal?.addEventListener('abort', () => cancelled.resolve(), { once: true });
        started.resolve();
      }
      return read(actor, query, binding, signal);
    });
    const before = await (await post(watch)).json();
    if (!validRefresh('members', before)) throw Error('Нет исходной версии показателей');
    const controller = new AbortController();
    const waiting = post({ ...watch, cursor: before.cursor }, controller.signal);
    await started.promise;
    const manual = await post({ ...member, operation: 'member_card' });
    expect(manual.status).toBe(200);
    expect(await manual.json()).toMatchObject({ user: alice, activity: { messages: null } });
    controller.abort();
    await expect(waiting).rejects.toMatchObject({ name: 'AbortError' });
    await cancelled.promise;
    expect(await (await post(watch)).json()).toEqual(before);
    expect((await post(check)).status).toBe(200);

    await stop();
    stop = undefined;
    expect((await post(watch)).status).toBe(503);
    expect((await fetch(web.base + '/healthz')).status).toBe(200);
    await f.message(scope, alice, '1', now);
    await f.reopen();
    stop = await startCabinetSocket(socket, operations());
    await web.restart();
    const after = await (await post(watch)).json();
    if (!validRefresh('members', after)) throw Error('Нет версии после восстановления');
    expect(after.changes.participants).not.toBe(before.changes.participants);
    expect(after.changes.profile).toBe(before.changes.profile);
    const stats = await (await post({ ...member, operation: 'member_stats' })).json();
    expect(stats).toMatchObject({ activity: { messages: 1 } });
    expect(stats).not.toHaveProperty('profile');
    expect(stats).not.toHaveProperty('gallery');
    const current = lifecycleBackend(f.storage).current(group);
    expect(current.generation).toBe(scope.generation);
    await f.storage.authorization.transaction(current, (tx) => tx.remove(admin, false));
    expect((await post(check)).status).toBe(403);
    expect((await post(watch)).status).toBe(403);
  } finally {
    await stop?.();
    await web.close();
    await f.close();
  }
});
