import { test, expect } from 'vitest';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { issueSession } from '../backend/src/session';
import { cabinetBotClient } from '../backend/src/cabinet-bot';
import { cabinetOperations, startCabinetSocket } from '../src/app/cabinet-bot';
import { commandExecution } from '../src/app/cabinet-command-execution';
import { addRestriction, restrictions } from '../src/storage/chat-restrictions';
import { lifecycleBackend } from '../src/storage/lifecycle-store';
import { admin, alice, group, profileFixture, twin } from './helpers/profile-fact-fixture';
import { contextCapabilities } from './helpers/context';
import { webFixture } from './helpers/web-cabinet';
import type { ControlAction } from '../src/contracts/cabinet-controls';
import type { CabinetQuery } from '../src/contracts/cabinet-bot';
import { controlFixture } from './helpers/cabinet-controls';
import { createChatQueue } from '../src/core/chat-queue/service';
import { validOutcome, validControls } from '../src/contracts/cabinet-controls';
import { cabinetQuery } from '../src/contracts/cabinet-bot';
test('один результат на сессию и запрос, конфликт редакций и отзыв роли', async () => {
  const { call, storage, target, actor, db } = await controlFixture();
  try {
    const session = 'a'.repeat(43);
    const read = await call(actor, { ...target, operation: 'local_controls' }, session);
    if (!read.ok || !validControls(read.value)) throw Error('read');
    const cmd = {
      ...target,
      operation: 'local_change',
      requestId: 'z'.repeat(32),
      expected: read.value.token,
      ticket: null,
      action: { kind: 'mode', mode: 'silent' },
    } as const;
    expect(cabinetQuery(cmd)).toEqual(cmd);
    expect(cabinetQuery({ ...cmd, action: { kind: 'off' } })).toBeUndefined();
    expect(await call(actor, cmd)).toMatchObject({ ok: false });
    for (let i = 0; i < 2; i++)
      expect(await call(actor, cmd, session)).toMatchObject({ value: { result: 'done' } });
    expect(await call(actor, cmd, 'b'.repeat(43))).toMatchObject({ value: { result: 'invalid' } });
    expect(await call(actor, { ...cmd, requestId: 'b'.repeat(32) }, session)).toMatchObject({
      value: { result: 'conflict' },
    });
    const receipt = { ...target, operation: 'local_receipt', requestId: cmd.requestId } as const;
    expect(await call(actor, receipt, session)).toMatchObject({ value: { result: 'done' } });
    db.prepare('DELETE FROM bot_admin_grants WHERE user_id=?').run(actor);
    expect(await call(actor, receipt, session)).toMatchObject({ ok: false });
  } finally {
    await storage.close();
  }
});

test('срок подтверждения ограничен, после перезапуска начатая отправка не повторяется', async () => {
  let now = 10000;
  const { storage, actor, call, read, target, db } = await controlFixture({ clock: () => now });
  const queue = createChatQueue({
    storage,
    tracing: { messageRetentionDays: 30 },
    handler: async () => 'completed',
  });
  const session = 'a'.repeat(43);
  try {
    const request = {
      ...target,
      requestId: 'a'.repeat(32),
      expected: (await read()).token,
      action: { kind: 'mode', mode: 'silent' },
    } as const;
    const prep = await call(
      actor,
      { ...request, operation: 'local_prepare', ticket: null },
      session,
    );
    if (!prep.ok || !validOutcome(prep.value) || !prep.value.proof) throw Error('prepare failed');
    const change = { ...request, operation: 'local_change', ticket: prep.value.proof } as const;
    now += 300000;
    expect(await call(actor, change, session)).toMatchObject({ value: { result: 'conflict' } });
    expect((await read()).mode).toBe('normal');
    db.prepare(
      "UPDATE cabinet_control_requests SET outcome='working',ticket=NULL WHERE request_id=?",
    ).run(request.requestId);
    await queue.start();
    expect(
      await call(
        actor,
        { ...target, operation: 'local_receipt', requestId: request.requestId },
        session,
      ),
    ).toMatchObject({ value: { result: 'unknown' } });
    expect(await call(actor, change, session)).toMatchObject({ value: { result: 'unknown' } });
    expect((await read()).mode).toBe('normal');
  } finally {
    await queue.stop();
    await storage.close();
  }
});

test('у сверки есть цель без текста, старая форма ответа и привязка к сессии сохраняются', async () => {
  const f = await controlFixture({ massMention: async () => true, responseLimit: 8 });
  try {
    const q = {
      ...f.target,
      requestId: 'm'.repeat(32),
      expected: (await f.read()).token,
      action: { kind: 'reminder', text: 'Встреча', at: '2032-06-01T11:00', draft: null },
      withResult: true,
    } as const;
    const p = await f.call(f.actor, { ...q, operation: 'local_prepare', ticket: null }, f.session);
    if (!p.ok || !validOutcome(p.value) || !p.value.proof) throw Error('prepare');
    const change = { ...q, operation: 'local_change', ticket: p.value.proof } as const;
    expect(cabinetQuery(change)).toEqual(change);
    const saved = await f.call(f.actor, change, f.session);
    expect(saved).toMatchObject({
      value: { result: 'done', target: { kind: 'reminder', id: '1' } },
    });
    const receipt = { ...f.target, operation: 'local_receipt', requestId: q.requestId } as const;
    expect(await f.call(f.actor, { ...receipt, withResult: true }, f.session)).toEqual(saved);
    expect(await f.call(f.actor, receipt, f.session)).toEqual({
      ok: true,
      value: { result: 'done', proof: null },
    });
    expect(await f.call(f.actor, { ...receipt, withResult: true }, 'b'.repeat(43))).toEqual({
      ok: true,
      value: { result: 'invalid', proof: null },
    });
    expect(await f.call(f.actor, change, f.session)).toEqual(saved);
    expect(f.db.prepare('SELECT count(*) FROM group_reminders').pluck().get()).toBe(1);
  } finally {
    await f.storage.close();
  }
});

test('сверка одного запроса не меняет другой, отзыв до подтверждения запрещает запись', async () => {
  const f = await controlFixture();
  try {
    const base = {
      ...f.target,
      expected: (await f.read()).token,
      action: { kind: 'mode', mode: 'silent' },
    } as const;
    const prepare = async (requestId: string) => {
      const result = await f.call(
        f.actor,
        { ...base, operation: 'local_prepare', requestId, ticket: null },
        f.session,
      );
      if (!result.ok || !validOutcome(result.value) || !result.value.proof) throw Error('prepare');
      return { ...base, operation: 'local_change', requestId, ticket: result.value.proof } as const;
    };
    const a = await prepare('a'.repeat(32)),
      b = await prepare('b'.repeat(32));
    f.db
      .prepare(
        "UPDATE cabinet_control_requests SET outcome='unknown',ticket=NULL WHERE request_id=?",
      )
      .run(a.requestId);
    expect(
      await f.call(
        f.actor,
        { operation: 'local_receipt', ...f.target, requestId: a.requestId },
        f.session,
      ),
    ).toMatchObject({ value: { result: 'unknown' } });
    f.db.prepare('DELETE FROM bot_admin_grants WHERE user_id=?').run(f.actor);
    expect(await f.call(f.actor, b, f.session)).toMatchObject({ ok: false, error: 'forbidden' });
    expect((await f.controls('owner').read()).mode).toBe('normal');
  } finally {
    await f.storage.close();
  }
});

test('после потери ответа, повторного открытия обеих БД и сокета опрос не уходит дважды, снят только выбранный мут', async () => {
  const f = await profileFixture();
  const socket = join(dirname(f.path), 'commands.sock');
  const targets: string[] = [];
  const start = () =>
    startCabinetSocket(
      socket,
      cabinetOperations({
        storage: f.storage,
        authorization: f.auth,
        ownerId: 'vk:17',
        group: (id) => id === group,
        execution: commandExecution(f.storage, () => true),
        responseLimit: 5,
        adapter: {
          planAuthor: 'vk:-42',
          actions: {
            async perform(scope, action, allow) {
              if (action.kind !== 'publish' || !(await allow())) return { status: 'rejected' };
              targets.push(scope.chatId);
              throw Error('Имитатор принял публикацию, ответ потерян');
            },
          },
          capabilities: async ({ chatId }) => {
            const caps = contextCapabilities(chatId);
            return { ...caps, support: { ...caps.support, edit: 'supported' } };
          },
        },
      }),
    );
  const web = await webFixture({ cabinet: cabinetBotClient(socket) });
  let stop: (() => Promise<void>) | undefined;
  try {
    const scope = await f.chat();
    const now = Date.now();
    await f.storage.authorization.transaction(scope, (tx) =>
      tx.grant({ userId: admin, basis: 'explicit', grantedAt: now, grantedBy: 'vk:17' }),
    );
    const revision = lifecycleBackend(f.storage).transaction(scope, (db) => {
      addRestriction(db, scope, alice, 'mute', now, null, null);
      return addRestriction(db, scope, twin, 'mute', now, null, null);
    });
    if (!revision) throw Error('Нет мута');
    const token = issueSession(admin, 'mini', now);
    const other = issueSession(admin, 'mini', now);
    web.store.finishMini('session-one', now + 60000, token.record);
    web.store.finishMini('session-two', now + 60000, other.record);
    const room = { chatId: group, generation: scope.generation } as const;
    const call = (query: CabinetQuery, auth = token) =>
      fetch(web.base + '/api/cabinet', {
        method: 'POST',
        headers: {
          origin: web.config.origin,
          authorization: 'Bearer ' + auth.token,
          'content-type': 'application/json',
        },
        body: JSON.stringify(query),
      });
    const read = async (query: CabinetQuery, auth = token) => {
      const reply = await call(query, auth);
      expect(reply.status, query.operation).toBe(200);
      const value: unknown = await reply.json();
      return value;
    };
    const send = async (action: ControlAction) => {
      const data = await read({ ...room, operation: 'local_controls' });
      if (!validControls(data)) throw Error('Нет настроек');
      const base = {
        ...room,
        expected: data.token,
        requestId: randomUUID(),
        action,
        withResult: true,
      } as const;
      const prep = await read({ ...base, operation: 'local_prepare', ticket: null });
      if (!validOutcome(prep) || !prep.proof) throw Error('Нет подтверждения');
      const change = { ...base, operation: 'local_change', ticket: prep.proof } as const;
      return {
        result: await read(change),
        change,
        receipt: {
          ...room,
          operation: 'local_receipt',
          requestId: base.requestId,
          withResult: true,
        } as const,
      };
    };
    stop = await start();
    const poll = await send({
      kind: 'poll',
      title: 'Когда?',
      options: ['Сейчас', 'Позже'],
      at: null,
      publicVote: true,
    });
    expect(poll.result).toMatchObject({ result: 'unknown' });
    expect(await read(poll.receipt)).toEqual(poll.result);
    const lift = await send({ kind: 'lift', revision, user: twin });
    expect(lift.result).toMatchObject({ result: 'done' });
    await stop();
    stop = undefined;
    expect((await call(poll.receipt)).status).toBe(503);
    await f.reopen();
    await web.restart();
    stop = await start();
    expect(await read(poll.receipt)).toEqual(poll.result);
    expect(await read(poll.receipt, other)).toMatchObject({ result: 'invalid' });
    expect(await read(poll.change)).toEqual(poll.result);
    expect(await read(lift.receipt)).toEqual(lift.result);
    expect(targets).toEqual([group]);
    const current = lifecycleBackend(f.storage).current(group);
    expect(
      lifecycleBackend(f.storage).transaction(current, (db) =>
        restrictions(db, current, Date.now()).map((r) => r.user),
      ),
    ).toEqual([alice]);
    await f.storage.authorization.transaction(current, (tx) => tx.remove(admin, false));
    expect((await call(poll.receipt)).status).toBe(403);
  } finally {
    await web.close();
    await stop?.();
    await f.close();
  }
});
