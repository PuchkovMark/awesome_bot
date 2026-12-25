import { validOutcome } from '../src/contracts/cabinet-controls';
import { randomUUID } from 'node:crypto';
import { issueSession } from '../backend/src/session';
import { webFixture } from './helpers/web-cabinet';
import { expect, test } from 'vitest';
import { controlFixture } from './helpers/cabinet-controls';
import { scopeFor } from './helpers/connection-scope';
import { reminderStore } from '../src/storage/reminder-store';
import { cabinetQuery } from '../src/contracts/cabinet-bot';
import { validSchedule, type ReminderQuery } from '../src/contracts/cabinet-reminders';
import type { UserId } from '../src/contracts/identifiers';

const now = Date.UTC(2026, 11, 22);
const fields = {
  text: 'Встреча',
  dueAt: now + 60000,
  timezone: 'Europe/Moscow',
  confirmation: () => ['Принято'],
};
const mine = { operation: 'my_reminders', view: 'local' } as const;
async function list(
  f: Awaited<ReturnType<typeof controlFixture>>,
  q: ReminderQuery,
  actor: UserId = f.actor,
) {
  const res = await f.call(actor, q, f.session);
  if (!res.ok || !validSchedule(q, res.value)) throw Error('Ошибка чтения расписания');
  return res.value.items;
}
test('два списка различают личные и общие записи с совпадающими номерами, два автора и две группы', async () => {
  const f = await controlFixture({ clock: () => now });
  try {
    const group = { operation: 'group_reminders', view: 'local', ...f.target } as const;
    const store = reminderStore(f.storage);
    const other = 'vk:10000000042';
    const room = scopeFor(f.storage, 'vk:2000000002');
    await f.storage.chats.create(room, { enabled: true, responseMode: 'normal', createdAt: 1 });
    expect(cabinetQuery({ ...mine, chatId: other })).toBeUndefined();
    expect(cabinetQuery(group)).toEqual(group);
    expect(await list(f, mine)).toEqual([]);
    expect(
      f.db.prepare('SELECT 1 FROM chat_connections WHERE chat_id=?').get(f.actor),
    ).toBeUndefined();
    const person = { userId: f.actor, scope: scopeFor(f.storage, f.actor) };
    store.create(
      person,
      { scope: f.scope, messageId: '1', originAt: now },
      { ...fields, text: 'Только себе' },
      now,
    );
    store.group.save(f.scope, f.actor, 'all', now, fields, now, 50);
    store.group.save(
      f.scope,
      other,
      'other',
      now,
      { ...fields, dueAt: now + 10000, text: 'Всем' },
      now,
      50,
    );
    store.group.save(room, f.actor, 'another', now, fields, now, 50);
    const rows = await list(f, group);
    expect(rows.map((r) => [r.text, r.mine, r.author])).toEqual([
      ['Всем', false, other],
      ['Встреча', true, f.actor],
    ]);
    expect(
      validSchedule(mine, { items: [{ ...rows[0], kind: 'private', mine: true, chatId: other }] }),
    ).toBe(false);
    expect((await list(f, mine)).map((r) => r.kind + '/' + r.id).sort()).toEqual([
      'group/1',
      'private/1',
    ]);
    expect(await list(f, { ...mine, view: 'owner' }, f.owner)).toEqual([]);
    expect(await f.call(f.owner, group, f.session)).toMatchObject({ error: 'forbidden' });
    expect(await list(f, { ...group, view: 'owner' }, f.owner)).toHaveLength(2);
    expect(await f.call(other, mine, f.session)).toMatchObject({ error: 'forbidden' });
    expect(await f.call(f.actor, { ...group, generation: 2 }, f.session)).toMatchObject({
      error: 'forbidden',
    });
    expect(validSchedule(group, { items: await list(f, mine) })).toBe(false);
    expect(validSchedule(mine, { items: await list(f, group) })).toBe(false);
    f.db
      .prepare(
        "INSERT INTO bot_admin_grants(chat_id,user_id,basis,granted_at) VALUES(?,?,'creator',1)",
      )
      .run(room.chatId, f.actor);
    expect(await list(f, mine)).toHaveLength(3);
  } finally {
    await f.storage.close();
  }
});
test('адрес другой группы не становится личным расписанием администратора с таким же ID', async () => {
  const f = await controlFixture({ clock: () => now });
  try {
    const actor = 'vk:2000000002';
    const other = scopeFor(f.storage, actor);
    await f.storage.chats.create(other, { enabled: true, responseMode: 'normal', createdAt: 1 });
    f.db
      .prepare(
        "INSERT INTO bot_admin_grants(chat_id,user_id,basis,granted_at) VALUES(?,?, 'explicit',1)",
      )
      .run(f.scope.chatId, actor);
    const store = reminderStore(f.storage);
    store.group.save(f.scope, actor, 'own', now, fields, now, 50);
    store.group.save(other, f.actor, 'other', now, { ...fields, text: 'Другая беседа' }, now, 50);
    const items = await list(f, mine, actor);
    expect(items).toMatchObject([{ kind: 'group', author: actor, chatId: f.scope.chatId }]);
    const denied = await f.call(
      actor,
      {
        operation: 'local_prepare',
        chatId: actor,
        generation: other.generation,
        requestId: randomUUID(),
        action: { kind: 'cancelReminder', id: 1, source: 'private' },
        expected: items[0]!.version,
        ticket: null,
      },
      f.session,
    );
    expect(denied).toMatchObject({ ok: false, error: 'forbidden' });
  } finally {
    await f.storage.close();
  }
});

test('личный ответ и черновик меняют только отметки автора', async () => {
  const f = await controlFixture({ clock: () => now });
  try {
    const other = 'vk:12';
    f.db
      .prepare(
        "INSERT INTO bot_admin_grants(chat_id,user_id,basis,granted_at) VALUES(?,?,'explicit',1)",
      )
      .run(f.target.chatId, other);
    const group = { operation: 'group_reminders', view: 'local', ...f.target } as const;
    const watch = { operation: 'watch', view: 'local' } as const;
    const before = await f.call(f.actor, { ...watch, ...f.target });
    const actorList = await f.call(f.actor, watch);
    const otherList = await f.call(other, watch);
    const reminders = reminderStore(f.storage).group;
    reminders.offer(f.scope, other, 'reply', now, 'digest', fields, now);
    reminders.prompt(f.scope, 'reply', 'prompt', now);
    expect(
      reminders.save(f.scope, other, 'reply', now, fields, now, 50, undefined, {
        digest: 'digest',
        prompt: 'prompt',
        replies: [{ messageId: 'reply', digest: 'digest' }],
      })?.kind,
    ).toBe('saved');
    f.db
      .prepare(
        "INSERT INTO group_reminders(chat_id,generation,author_id,origin_at,origin_event,state,text,draft,expires_at) VALUES(?,?,?,?,'draft','draft','Когда','{}',?)",
      )
      .run(f.target.chatId, 1, other, now, now + 3000);
    expect(await f.call(f.actor, { ...watch, ...f.target })).toEqual(before);
    expect(await f.call(f.actor, watch)).toEqual(actorList);
    expect(await f.call(other, watch)).not.toEqual(otherList);
    expect(await list(f, group)).toEqual([]);
    expect(await list(f, group, other)).toMatchObject([{ state: 'draft' }]);
    expect(await list(f, mine, other)).toMatchObject([{ kind: 'reply' }, { state: 'draft' }]);
  } finally {
    await f.storage.close();
  }
});
test('отзыв во время получения имён закрывает и запоздалую страницу', async () => {
  const f = await controlFixture({
    clock: () => now,
    memberNames: async () => {
      f.db.prepare('DELETE FROM bot_admin_grants').run();
      return new Map();
    },
  });
  try {
    reminderStore(f.storage).group.save(f.scope, 'vk:12', 'all', now, fields, now, 50);
    expect(
      await f.call(
        f.actor,
        { ...f.target, operation: 'group_reminders', view: 'local' },
        f.session,
      ),
    ).toEqual({ ok: false, error: 'forbidden' });
  } finally {
    await f.storage.close();
  }
});

test('HTTP позволяет локальному администратору только свой режим и не принимает автора из формы', async () => {
  const f = await controlFixture();
  const web = await webFixture({ cabinet: f.call });
  try {
    const token = issueSession(f.actor, 'mini', Date.now());
    web.store.finishMini('fixture', Date.now() + 60000, token.record);
    const post = (q: unknown) =>
      fetch(web.base + '/api/cabinet', {
        method: 'POST',
        headers: {
          origin: web.config.origin,
          'Content-Type': 'application/json',
          authorization: 'Bearer ' + token.token,
        },
        body: JSON.stringify(q),
      });
    expect((await post(mine)).status).toBe(200);
    expect((await post({ ...mine, view: 'owner' })).status).toBe(403);
    expect((await post({ ...mine, actor: f.owner })).status).toBe(400);
    expect((await post({ operation: 'group_reminders', ...f.target, view: 'local' })).status).toBe(
      200,
    );
    f.db.prepare('DELETE FROM bot_admin_grants').run();
    expect((await post(mine)).status).toBe(403);
  } finally {
    await web.close();
    await f.storage.close();
  }
});

type Fixture = Awaited<ReturnType<typeof controlFixture>>;
async function prepareCancel(
  f: Fixture,
  item: Awaited<ReturnType<typeof list>>[number],
  owner = false,
) {
  const actor = owner ? f.owner : f.actor;
  const base = {
    chatId: item.chatId,
    generation: item.generation,
    requestId: randomUUID(),
    action: { kind: 'cancelReminder', id: item.id, source: item.kind },
    expected: item.version,
    withResult: true,
  } as const;
  const prepare = {
    ...base,
    operation: owner ? ('owner_prepare' as const) : ('local_prepare' as const),
    ticket: null,
  };
  expect(cabinetQuery(prepare)).toEqual(prepare);
  const p = await f.call(actor, prepare, f.session);
  if (!p.ok || !validOutcome(p.value) || !p.value.proof)
    throw Error('Не удалось подготовить отмену');
  const command = {
    ...base,
    operation: owner ? ('owner_change' as const) : ('local_change' as const),
    ticket: p.value.proof,
  };
  return { command, apply: () => f.call(actor, command, f.session) };
}
test.each(['владелец', 'создатель', 'администратор'] as const)(
  '%s снимает чужое общее, не видит чужое личное, повтор получает прежнюю квитанцию',
  async (role) => {
    const f = await controlFixture({ clock: () => now });
    try {
      const owner = role === 'владелец';
      const other = 'vk:12';
      if (role === 'создатель') f.db.prepare("UPDATE bot_admin_grants SET basis='creator'").run();
      const actor = owner ? f.owner : f.actor;
      const store = reminderStore(f.storage);
      const person = { userId: other, scope: scopeFor(f.storage, other) } as const;
      store.create(person, { scope: f.scope, messageId: '1', originAt: now }, fields, now);
      store.group.save(f.scope, other, 'all', now, fields, now, 50);
      const q = {
        operation: 'group_reminders',
        view: owner ? 'owner' : 'local',
        ...f.target,
      } as const;
      const [item] = await list(f, q, actor);
      const { apply, command } = await prepareCancel(f, item!, owner);
      expect(
        await f.call(actor, { ...command, action: { ...command.action, id: 2 } }, f.session),
      ).toMatchObject({ value: { result: 'invalid' } });
      expect(
        await f.call(
          actor,
          { ...command, chatId: other, action: { ...command.action, source: 'private' } },
          f.session,
        ),
      ).toMatchObject({ error: 'forbidden' });
      expect(await f.call(actor, command, 'b'.repeat(43))).toMatchObject({
        value: { result: 'invalid' },
      });
      expect(store.list(person, now)[0]?.state).toBe('pending');
      expect((await list(f, q, actor))[0]?.state).toBe('pending');
      expect(await apply()).toMatchObject({ value: { result: 'done' } });
      expect(await apply()).toMatchObject({ value: { result: 'done' } });
      expect((await list(f, q, actor))[0]).toMatchObject({ state: 'cancelled', text: null });
      expect(store.group.next(fields.dueAt)).toBeUndefined();
    } finally {
      await f.storage.close();
    }
  },
);
test('отзыв до подтверждения оставляет напоминание в расписании', async () => {
  const f = await controlFixture({ clock: () => now });
  try {
    const store = reminderStore(f.storage);
    store.group.save(f.scope, f.actor, 'all', now, fields, now, 50);
    const { apply } = await prepareCancel(f, (await list(f, mine))[0]!);
    f.db.prepare('DELETE FROM bot_admin_grants').run();
    expect(await apply()).toMatchObject({ error: 'forbidden' });
    expect(store.group.next(fields.dueAt)?.state).toBe('pending');
  } finally {
    await f.storage.close();
  }
});
test('одинаковые номера в личке и группе не смешиваются при отмене автором', async () => {
  const f = await controlFixture({ clock: () => now });
  try {
    const store = reminderStore(f.storage);
    store.create(
      { scope: scopeFor(f.storage, f.actor), userId: f.actor },
      { scope: f.scope, messageId: '1', originAt: now },
      fields,
      now,
    );
    store.group.save(f.scope, f.actor, 'all', now, fields, now, 50);
    const items = await list(f, mine);
    for (const item of items)
      expect(await (await prepareCancel(f, item)).apply()).toMatchObject({
        value: { result: 'done' },
      });
    expect(await list(f, mine)).toMatchObject([
      { text: null, state: 'cancelled' },
      { text: null, state: 'cancelled' },
    ]);
  } finally {
    await f.storage.close();
  }
});
test.each([false, true])(
  'отмена во время оформления и при передаче в VK, отправка началась %s',
  async (started) => {
    const f = await controlFixture({ clock: () => now });
    try {
      const store = reminderStore(f.storage).group;
      store.save(f.scope, f.actor, 'all', now, fields, now, 50);
      const { apply } = await prepareCancel(f, (await list(f, mine))[0]!);
      const row = store.claimWording(f.scope, store.next(fields.dueAt)!, fields.dueAt, 50)!;
      if (started) expect(store.start(f.scope, row, fields.dueAt, 50)).toBe(true);
      expect(await apply()).toMatchObject({ value: { result: started ? 'sending' : 'done' } });
      if (!started) {
        expect(store.retryWording(row, fields.dueAt)).toBe(false);
        expect(store.start(f.scope, row, fields.dueAt, 50)).toBe(false);
      }
    } finally {
      await f.storage.close();
    }
  },
);

test('после потери ответа отмена видна в обоих расписаниях, сверка и повтор не меняют результат', async () => {
  const f = await controlFixture({ clock: () => now });
  try {
    const store = reminderStore(f.storage);
    store.group.save(f.scope, f.actor, 'all', now, fields, now, 50);
    const group = { operation: 'group_reminders', view: 'local', ...f.target } as const;
    const [item] = await list(f, group);
    const { apply, command } = await prepareCancel(f, item!);
    await apply();
    const after = await list(f, mine);
    expect(after).toMatchObject([{ id: item!.id, state: 'cancelled', text: null }]);
    expect(
      await f.call(
        f.actor,
        { operation: 'local_receipt', ...f.target, requestId: command.requestId },
        f.session,
      ),
    ).toMatchObject({ value: { result: 'done' } });
    expect(await apply()).toMatchObject({ value: { result: 'done' } });
    expect(await list(f, mine)).toEqual(after);
    expect(await list(f, group)).toMatchObject([{ id: item!.id, state: 'cancelled', text: null }]);
    expect(store.group.next(fields.dueAt)).toBeUndefined();
  } finally {
    await f.storage.close();
  }
});
