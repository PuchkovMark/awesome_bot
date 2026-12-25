import { expect, test, vi } from 'vitest';
import type { Moderate } from '../src/contracts/moderation';
import { createGroupReminderHandlers } from '../src/app/group-reminders';
import { createLifecycleService } from '../src/core/lifecycle/service';
import { reminderStore } from '../src/storage/reminder-store';
import { cabinetQuery } from '../src/contracts/cabinet-bot';
import { controlFixture } from './helpers/cabinet-controls';
import { scopeFor } from './helpers/connection-scope';

const denied = { ok: false, error: 'forbidden' };
test('владелец открывает действующие группы без местной роли и не попадает в их состав', async () => {
  const { storage, actor, db, call, owner, target, session, controls } = await controlFixture();
  try {
    const another = scopeFor(storage, 'vk:2000000002');
    await storage.chats.create(another, { enabled: true, createdAt: 10, responseMode: 'silent' });
    const room = { chatId: another.chatId, generation: another.generation };
    const q = { operation: 'owner_controls', ...target } as const;
    expect(cabinetQuery(q)).toEqual(q);
    expect(cabinetQuery({ ...q, view: 'owner' })).toBeUndefined();
    expect(cabinetQuery({ ...q, operation: 'owner_command' })).toBeUndefined();
    const local = () => call(owner, { operation: 'member_chats' });
    const before = await local();
    expect(before).toMatchObject({ value: { chats: [] } });
    expect(await controls('owner').read()).toMatchObject({
      mode: 'normal',
      people: [],
      explanation: null,
    });
    expect(await controls('owner', room).read()).toMatchObject({ mode: 'silent' });
    expect(await local()).toEqual(before);
    expect(await call(owner, { ...target, operation: 'local_controls' }, session)).toEqual(denied);
    for (const user of [actor, 'vk:22'] as const)
      expect(await call(user, q, session)).toEqual(denied);
    expect(await call(owner, q)).toEqual(denied);
    for (const bad of [
      { ...q, chatId: 'vk:99' as const },
      { ...q, generation: target.generation + 1 },
      { ...q, chatId: 'vk:2000000029' as const },
    ]) {
      expect(await call(owner, bad, session)).toEqual(denied);
    }
    db.prepare(
      "INSERT INTO bot_admin_grants(chat_id,user_id,basis,granted_at) VALUES(?,?,'creator',1)",
    ).run(target.chatId, owner);
    expect((await controls('owner').read()).mode).toBe('normal');
    db.prepare('INSERT INTO personal_retained_denials VALUES(?,?,?)').run(
      target.chatId,
      target.generation,
      owner,
    );
    expect(await call(owner, { ...target, operation: 'local_controls' }, session)).toEqual(denied);
    expect((await controls('owner').read()).mode).toBe('normal');
    db.prepare('UPDATE chats SET enabled=0 WHERE chat_id=?').run(target.chatId);
    expect(await call(owner, q, session)).toEqual(denied);
    db.prepare(
      "UPDATE chat_connections SET state='uncertain',pause_reason='startup' WHERE chat_id=?",
    ).run(room.chatId);
    expect(await call(owner, { ...q, ...room }, session)).toEqual(denied);
  } finally {
    await storage.close();
  }
});

test('владелец управляет новым активным подключением до первого сообщения', async () => {
  const { storage, controls, db, owner, call } = await controlFixture();
  try {
    const scope = scopeFor(storage, 'vk:2000000002');
    const room = controls('owner', { chatId: scope.chatId, generation: scope.generation });
    expect(await storage.chats.get(scope)).toBeNull();
    expect(await room.read()).toMatchObject({ mode: 'normal', greeting: false });
    expect(await storage.chats.get(scope)).toBeNull();
    expect(await room.save({ kind: 'welcome', value: 'Добро пожаловать!' })).toBe('done');
    expect(await room.save({ kind: 'timezone', value: 'Asia/Tokyo' })).toBe('done');
    expect(await room.read()).toMatchObject({
      timezone: 'Asia/Tokyo',
      welcomeText: 'Добро пожаловать!',
    });
    expect(await call(owner, { operation: 'member_chats' })).toMatchObject({
      value: { chats: [] },
    });
    expect(
      db.prepare('SELECT 1 FROM bot_admin_grants WHERE chat_id=?').get(scope.chatId),
    ).toBeUndefined();
  } finally {
    await storage.close();
  }
});

test('до первого сообщения приглашавший защищён, другому участнику можно выдать права', async () => {
  const inviter = 'vk:23',
    user = 'vk:24';
  const { storage, controls, db, call, owner, session } = await controlFixture({
    controlMembers: async () => ({
      complete: true,
      people: 2,
      members: ([inviter, user] as const).map((userId) => ({
        userId,
        role: 'member' as const,
        kickable: true,
        joinedAt: 1,
      })),
    }),
    moderate: async () => 'confirmed',
  });
  try {
    const scope = scopeFor(storage, 'vk:2000000002');
    const target = { chatId: scope.chatId, generation: scope.generation };
    db.prepare('UPDATE chat_connections SET inviter_id=? WHERE chat_id=?').run(
      inviter,
      target.chatId,
    );
    const room = controls('owner', target);
    const prepare = {
      operation: 'owner_prepare',
      ...target,
      requestId: 'fresh-protected-inviter',
      ticket: null,
      expected: (await room.read()).token,
      action: { kind: 'kick', user: inviter, at: null },
    } as const;
    expect(await call(owner, prepare, session)).toMatchObject({
      value: { result: 'invalid', proof: null },
    });
    expect(await storage.chats.get(scope)).toBeNull();
    expect(await room.save({ kind: 'grant', user }, true)).toBe('done');
    expect(
      db
        .prepare('SELECT user_id FROM bot_admin_grants WHERE chat_id=? ORDER BY user_id')
        .pluck()
        .all(target.chatId),
    ).toEqual([inviter, user]);
  } finally {
    await storage.close();
  }
});

test('ответ о составе отбрасывается, если группа выключена во время загрузки', async () => {
  const started = Promise.withResolvers<void>(),
    finish = Promise.withResolvers<void>();
  const { storage, call, db, owner, target, session } = await controlFixture({
    controlMembers: async () => {
      started.resolve();
      await finish.promise;
      return { complete: true, people: 0, members: [] };
    },
  });
  try {
    const request = call(
      owner,
      { ...target, operation: 'owner_controls', panel: 'people' },
      session,
    );
    expect(await Promise.race([started.promise, request])).toBeUndefined();
    db.prepare('UPDATE chats SET enabled=0 WHERE chat_id=?').run(target.chatId);
    finish.resolve();
    expect(await request).toEqual(denied);
  } finally {
    finish.resolve();
    await storage.close();
  }
});

test('правка местного администратора обновляет экран владельца', async () => {
  const { storage, owner, target, call, save, session } = await controlFixture();
  try {
    const watch = () => call(owner, { ...target, operation: 'watch', view: 'owner' }, session);
    const first = await watch();
    expect(first).toMatchObject({ ok: true, value: { changes: { settings: expect.any(String) } } });
    expect(await save({ kind: 'welcome', value: 'Новое приветствие' })).toBe('done');
    expect(await watch()).not.toEqual(first);
  } finally {
    await storage.close();
  }
});

test('изменения владельца видны местному администратору только в выбранной группе', async () => {
  const { storage, owner, actor, db, call, target, controls, read, save } = await controlFixture();
  try {
    const other = scopeFor(storage, 'vk:2000000002');
    await storage.chats.create(other, { enabled: true, createdAt: 10, responseMode: 'normal' });
    const room = controls('owner', { chatId: other.chatId, generation: other.generation });
    const before = await room.read();
    const editor = controls('owner');
    expect(await editor.save({ kind: 'welcome', value: 'Здравствуй, {имя}!' })).toBe('done');
    expect(await editor.save({ kind: 'questions', lines: ['Откуда вы?'] }, true)).toBe('done');
    const entry = (await editor.read()).passport.find((p) => p.section === 'rules')!;
    expect(
      await editor.save({
        kind: 'passport',
        section: 'rules',
        revision: entry.revision,
        value: 'Уважение',
      }),
    ).toBe('done');
    expect(await read()).toMatchObject({
      welcomeText: 'Здравствуй, {имя}!',
      questions: ['Откуда вы?'],
      passport: expect.arrayContaining([
        expect.objectContaining({ section: 'rules', text: 'Уважение' }),
      ]),
    });
    const snapshot = await editor.read();
    expect(await save({ kind: 'mode', mode: 'silent' })).toBe('done');
    expect(await editor.save({ kind: 'mode', mode: 'active' }, false, snapshot.token)).toBe(
      'conflict',
    );
    expect((await editor.read()).mode).toBe('silent');
    expect(await room.read()).toEqual(before);
    expect(await call(owner, { operation: 'member_chats' })).toMatchObject({
      value: { chats: [] },
    });
    expect(
      db.prepare('SELECT user_id FROM bot_admin_grants WHERE chat_id=?').pluck().all(target.chatId),
    ).toEqual([actor]);
  } finally {
    await storage.close();
  }
});

test('одинаковый пользователь в двух режимах не может перенести квитанцию или подтверждение', async () => {
  let now = 1000;
  const { storage, owner, actor, db, call, target, session, controls } = await controlFixture({
    clock: () => now,
  });
  try {
    db.prepare(
      "INSERT INTO bot_admin_grants(chat_id,user_id,basis,granted_at) VALUES(?,?,'explicit',1)",
    ).run(target.chatId, owner);
    const local = await call(owner, { ...target, operation: 'local_controls' }, session);
    if (!local.ok || !('token' in local.value)) throw Error('нет местного доступа');
    const state = await controls('owner').read();
    expect(local.value.token).not.toBe(state.token);
    const cmd = {
      ...target,
      action: { kind: 'disableAutonomous' },
      requestId: 'a'.repeat(28),
      expected: state.token,
    } as const;
    const prepare = { ...cmd, operation: 'owner_prepare', ticket: null } as const;
    expect(cabinetQuery(prepare)).toEqual(prepare);
    const prepared = await call(owner, prepare, session);
    if (!prepared.ok || !('proof' in prepared.value) || !prepared.value.proof)
      throw Error('нет подтверждения');
    const change = { ...cmd, operation: 'owner_change', ticket: prepared.value.proof } as const;
    const receipt = { ...target, operation: 'owner_receipt', requestId: cmd.requestId } as const;
    const invalid = { value: { result: 'invalid' } };
    expect(await call(actor, change, session)).toEqual(denied);
    expect(await call(owner, change, 'b'.repeat(43))).toMatchObject(invalid);
    expect(await call(owner, { ...change, operation: 'local_change' }, session)).toMatchObject(
      invalid,
    );
    expect(await call(owner, { ...receipt, operation: 'local_receipt' }, session)).toMatchObject(
      invalid,
    );
    expect(await call(owner, receipt, session)).toMatchObject({
      value: { result: 'prepared', proof: null },
    });
    const other = scopeFor(storage, 'vk:2000000003');
    await storage.chats.create(other, { enabled: true, createdAt: 10, responseMode: 'normal' });
    expect(
      await call(owner, { ...change, chatId: other.chatId, generation: other.generation }, session),
    ).toMatchObject(invalid);
    expect(await call(owner, change, session, AbortSignal.abort())).toEqual(denied);
    expect((await controls('owner').read()).autonomousDisabled).toBe(false);
    for (let i = 0; i < 2; i++)
      expect(await call(owner, change, session)).toMatchObject({ value: { result: 'done' } });
    expect(await call(owner, receipt, session)).toMatchObject({ value: { result: 'done' } });
    const fresh = {
      ...prepare,
      expected: (await controls('owner').read()).token,
      requestId: 'b'.repeat(28),
    };
    const expired = await call(owner, fresh, session);
    if (!expired.ok || !('proof' in expired.value)) throw Error('нет подтверждения');
    now += 300000;
    expect(
      await call(
        owner,
        { ...fresh, operation: 'owner_change', ticket: expired.value.proof },
        session,
      ),
    ).toMatchObject({ value: { result: 'conflict' } });
  } finally {
    await storage.close();
  }
});

test('владелец назначает администратора, сохраняет защиту участников и снимает ограничения', async () => {
  const user = 'vk:10000000042',
    creator = 'vk:3000000042';
  const moderate = vi.fn<Moderate>(async (_scope, _op, current) =>
    current() ? 'confirmed' : 'rejected',
  );
  const { storage, db, controls, target, owner, actor, session, call } = await controlFixture({
    moderate,
    controlMembers: async () => ({
      complete: true,
      people: 3,
      members: ([user, creator, 'vk:11'] as const).map((userId) => ({
        userId,
        ...(userId === creator && { creator: true }),
        role: 'member' as const,
        kickable: true,
        joinedAt: 10,
      })),
    }),
  });
  try {
    const { save } = controls('owner');
    const roster = async () => {
      const r = await call(
        owner,
        { ...target, operation: 'owner_controls', panel: 'people' },
        session,
      );
      if (!r.ok || !('restrictions' in r.value)) throw Error('нет списка');
      return r.value;
    };
    expect((await roster()).people).not.toContainEqual(expect.objectContaining({ user: owner }));
    expect(await save({ kind: 'grant', user }, true)).toBe('done');
    expect(
      db.prepare('SELECT granted_by FROM bot_admin_grants WHERE user_id=?').pluck().get(user),
    ).toBe(owner);
    const expected = (await controls('owner').read()).token;
    for (const id of [user, actor, creator, owner] as const) {
      const prepare = {
        ...target,
        operation: 'owner_prepare',
        ticket: null,
        expected,
        requestId: 'protected-target-' + id.slice(3),
        action: { kind: 'kick', user: id, at: null },
      } as const;
      expect(await call(owner, prepare, session)).toMatchObject({
        value: { result: 'invalid', proof: null },
      });
    }
    expect(moderate).not.toHaveBeenCalled();
    expect(await save({ kind: 'remove', user }, true)).toBe('done');
    expect(await save({ kind: 'kick', user, at: null }, true)).toBe('done');
    for (const kind of ['mute', 'ban'] as const) {
      expect(await save({ kind, user, at: null }, true)).toBe('done');
      const item = (await roster()).restrictions.find((r) => r.kind === kind)!;
      expect(item).toMatchObject({ user, until: null });
      expect(await save({ kind: 'lift', user, revision: item.revision }, true)).toBe('done');
      expect((await roster()).restrictions).toEqual([]);
    }
    expect(moderate.mock.calls.filter(([, cmd]) => cmd.kind === 'kick')).toHaveLength(2);
  } finally {
    await storage.close();
  }
});

test('напоминание владельца без членства срабатывает один раз, черновики другого автора закрыты', async () => {
  const now = Date.UTC(2032, 5, 1, 7);
  const { storage, controls, owner, actor, scope, db, authorization, read } = await controlFixture({
    massMention: async () => true,
    responseLimit: 8,
    clock: () => now,
  });
  const sent: string[] = [];
  const handler = createGroupReminderHandlers({
    storage,
    signal: new AbortController().signal,
    limit: 8,
    lifecycle: createLifecycleService({
      storage,
      ownerId: owner,
      source: {
        async observe() {
          return { confidence: 'confirmed', bot: 'present' };
        },
      },
    }),
    authorized: async (room, userId) =>
      (await authorization.check(authorization.context({ scope: room, userId }), 'reminder.group'))
        .allowed,
    channel: {
      replyGroupControl: vi.fn(),
      massMentionsAllowed: async () => true,
      confirmGroupReminder: async () => false,
      sendGroupReminder: async (room, text, _id, _received, guard) => {
        expect(room.chatId).toBe(scope.chatId);
        expect(await guard.allow()).toBe(true);
        expect(guard.beforeSend()).toBe(true);
        sent.push(text);
        return 'delivered' as const;
      },
    },
  });
  try {
    reminderStore(storage).group.save(
      scope,
      actor,
      'draft-1',
      now,
      { draft: { needs: 'time' }, text: 'Чужой черновик' },
      now,
      8,
    );
    const draft = (await read()).drafts[0]!;
    expect(draft.text).toBe('Чужой черновик');
    const editor = controls('owner');
    expect((await editor.read()).drafts).toEqual([]);
    const action = {
      kind: 'reminder',
      at: '2032-06-01T11:00',
      text: 'Встреча',
      draft: null,
    } as const;
    expect(
      await editor.save({ ...action, draft: { id: draft.id, token: draft.token } }, true),
    ).toBe('conflict');
    expect(await editor.save(action, true)).toBe('done');
    expect(
      db.prepare("SELECT author_id FROM group_reminders WHERE state='pending'").pluck().get(),
    ).toBe(owner);
    vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2032, 5, 1, 8));
    expect(await handler.due()).toBe(true);
    expect(await handler.due()).toBe(false);
    expect(sent).toEqual(['Встреча']);
    expect(
      db.prepare('SELECT state FROM group_reminders WHERE author_id=?').pluck().get(owner),
    ).toBe('delivered');
  } finally {
    vi.restoreAllMocks();
    await storage.close();
  }
});

test('после восстановления того же поколения старое подтверждение владельца отклоняется', async () => {
  const { storage, controls, db, owner, call, target, session, authorization } =
    await controlFixture();
  try {
    const editor = controls('owner');
    const before = await editor.read();
    const q = {
      ...target,
      action: { kind: 'disableAutonomous' },
      ticket: null,
      expected: before.token,
      requestId: 'resume-current-group',
      operation: 'owner_prepare',
    } as const;
    const prepared = await call(owner, q, session);
    if (!prepared.ok || !('proof' in prepared.value) || !prepared.value.proof)
      throw Error('нет подтверждения');
    const cmd = { ...q, operation: 'owner_change', ticket: prepared.value.proof } as const;
    db.prepare(
      "UPDATE chat_connections SET revision=revision+1,state='uncertain',pause_reason='startup' WHERE chat_id=?",
    ).run(target.chatId);
    expect(await call(owner, cmd, session)).toEqual(denied);
    db.prepare(
      "UPDATE chat_connections SET revision=revision+1,state='active',pause_reason=NULL WHERE chat_id=?",
    ).run(target.chatId);
    expect(await call(owner, cmd, session)).toMatchObject({ value: { result: 'conflict' } });
    expect((await editor.read()).autonomousDisabled).toBe(before.autonomousDisabled);
    const again = {
      ...q,
      expected: (await editor.read()).token,
      requestId: 'owner-access-changed',
    };
    const next = await call(owner, again, session);
    if (!next.ok || !('proof' in next.value)) throw Error('нет подтверждения');
    authorization.dispose();
    expect(
      await call(owner, { ...again, operation: 'owner_change', ticket: next.value.proof }, session),
    ).toEqual(denied);
  } finally {
    await storage.close();
  }
});
