import { storageFixture } from './helpers/storage-fixture';
import { controlFixture } from './helpers/cabinet-controls';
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

test('обзор и работа Пенька используют одну отметку отчёта, старый обзор сохраняет форму', async () => {
  const f = await controlFixture();
  try {
    const other = scopeFor(f.storage, 'vk:2000000002');
    await f.storage.chats.create(other, { enabled: true, responseMode: 'normal', createdAt: 1 });
    const read = async (
      topic: 'overview' | 'overview_reports' | 'activity',
      view: 'local' | 'owner' = 'local',
    ) => {
      const result = await f.call(view === 'local' ? f.actor : f.owner, {
        operation: 'watch',
        ...f.target,
        view,
        topic,
      });
      if (!result.ok || !validRefresh(topic, result.value)) throw Error('snapshot');
      return result.value.changes;
    };
    const old = await read('overview'),
      before = await read('overview_reports');
    expect(old).not.toHaveProperty('reports');
    const update = f.db.prepare(
      'UPDATE cabinet_live_versions SET reports=reports+1 WHERE chat_id=?',
    );
    update.run(other.chatId);
    expect(() =>
      f.db.transaction(() => {
        update.run(f.target.chatId);
        throw Error('откат');
      })(),
    ).toThrow('откат');
    expect(await read('overview_reports')).toEqual(before);
    update.run(f.target.chatId);
    const after = await read('overview_reports');
    expect(after.reports).not.toBe(before.reports);
    expect(after).toEqual({ ...before, reports: (await read('activity')).reports });
    expect((await read('overview_reports', 'owner')).reports).toBe(after.reports);
    expect(await read('overview')).toEqual(old);
  } finally {
    await f.storage.close();
  }
});

test('подтверждение формы и расписания через сокет учитывает сессию, частичный и полный отзыв', async () => {
  const f = await controlFixture(),
    files = storageFixture();
  const socket = join(files.directory, 'access.sock');
  const stop = await startCabinetSocket(socket, f.call);
  const web = await webFixture({ cabinet: cabinetBotClient(socket) });
  try {
    const now = Date.now();
    const first = issueSession(f.actor, 'mini', now),
      second = issueSession(f.actor, 'mini', now);
    web.store.finishMini('one', now + 60000, first.record);
    web.store.finishMini('two', now + 60000, second.record);
    const other = scopeFor(f.storage, 'vk:2000000002');
    await f.storage.chats.create(other, { enabled: true, responseMode: 'normal', createdAt: 1 });
    f.db
      .prepare(
        "INSERT INTO bot_admin_grants(chat_id,user_id,basis,granted_at) VALUES(?,?,'explicit',1)",
      )
      .run(other.chatId, f.actor);
    const post = (query: CabinetWatch, session = first) =>
      fetch(web.base + '/api/cabinet', {
        method: 'POST',
        headers: {
          origin: web.config.origin,
          'Content-Type': 'application/json',
          authorization: 'Bearer ' + session.token,
        },
        body: JSON.stringify(query),
      });
    const mine = { operation: 'watch', view: 'local', topic: 'mine', guard: true } as const;
    const rights = { ...mine, ...f.target, topic: 'access' } as const;
    const read = async (query: CabinetWatch, session = first) => {
      const res = await post(query, session);
      const body: unknown = await res.json();
      if (!validRefresh(query.topic!, body, true))
        throw Error('Нет подтверждения прав ' + res.status);
      return body;
    };
    expect(cabinetQuery({ ...rights, cursor: 'c'.repeat(43) })).toBeUndefined();
    const before = await read(mine),
      form = await read(rights);
    expect(Object.keys(before.changes)).toEqual(['settings']);
    expect((await read(rights, second)).guard).not.toEqual(form.guard);
    const legacy = await (
      await post({ ...f.target, operation: 'watch', topic: 'access', view: 'local' })
    ).json();
    expect(validRefresh('access', legacy)).toBe(true);
    expect(validRefresh('access', legacy, true)).toBe(false);
    const personal = scopeFor(f.storage, f.actor);
    await f.storage.chats.create(personal, { enabled: true, responseMode: 'normal', createdAt: 1 });
    const privateOn = await read(mine);
    expect(privateOn.changes.settings).not.toBe(before.changes.settings);
    f.db.prepare('UPDATE chats SET enabled=0 WHERE chat_id=?').run(f.actor);
    expect((await read(mine)).changes.settings).toBe(before.changes.settings);
    f.db.prepare('DELETE FROM bot_admin_grants WHERE chat_id=?').run(f.target.chatId);
    expect((await post(rights)).status).toBe(403);
    expect((await read(mine)).changes.settings).not.toBe(before.changes.settings);
    f.db.prepare('DELETE FROM bot_admin_grants WHERE chat_id=?').run(other.chatId);
    expect((await post(mine)).status).toBe(403);
  } finally {
    await web.close();
    await stop();
    await f.storage.close();
    files.cleanup();
  }
});
