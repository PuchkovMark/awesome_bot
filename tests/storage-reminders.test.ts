import Database from 'better-sqlite3';
import { expect, test } from 'vitest';
import { createLifecycleService } from '../src/core/index';
import { migrate } from '../src/storage/migrate';
import { migrations } from '../src/storage/migrations/index';
import { openStorage } from '../src/storage/index';
import { reminderStore, reminderGraceMs, reminderStatusMs } from '../src/storage/reminder-store';
import { removeRecapRequestSchema, storageFixture } from './helpers/storage-fixture';

const now = Date.parse('2026-11-23T12:00:00Z');
const ownerId = 'vk:99';
const dueAt = now + 60_000;
const fields = {
  text: 'взять документы',
  dueAt,
  timezone: 'Europe/Moscow',
  confirmation: () => ['Назначено'],
};
const source = { messageId: '1', originAt: now };

function created(assignment: ReturnType<ReturnType<typeof reminderStore>['create']>) {
  if (assignment?.kind !== 'created') throw Error('Ожидалось новое напоминание');
  return assignment.item;
}

async function fixture(storage: Awaited<ReturnType<typeof openStorage>>) {
  const life = createLifecycleService({
    storage,
    ownerId,
    source: {
      async observe() {
        return { confidence: 'confirmed', bot: 'present' };
      },
    },
  });
  for (const id of ['vk:41', 'vk:42', 'vk:2000000041'] as const) {
    try {
      life.current(id);
    } catch {
      await life.verify(id);
    }
  }
  return {
    life,
    one: { userId: 'vk:41', scope: life.admissionScope('vk:41') } as const,
    two: { userId: 'vk:42', scope: life.admissionScope('vk:42') } as const,
    group: life.admissionScope('vk:2000000041'),
    store: reminderStore(storage),
  };
}

test('личные записи, отмена, срок статуса и дедупликация сохраняются при открытии БД', async () => {
  const files = storageFixture();
  let storage = await openStorage(files.path);
  try {
    let f = await fixture(storage);
    const input = { scope: f.group, ...source };
    const first = created(f.store.create(f.one, input, fields, now));
    expect(f.store.create(f.one, input, fields, now)).toEqual({ kind: 'existing', item: first });
    const second = created(f.store.create(f.one, { ...input, messageId: '2' }, fields, now));
    expect(second.id).not.toBe(first.id);
    expect(f.store.cancel(f.two, first.id, now)).toBe('missing');
    expect(f.store.list(f.two, now)).toEqual([]);
    expect(f.store.cancel(f.one, first.id, now)).toBe('cancelled');
    await storage.close();

    storage = await openStorage(files.path);
    f = await fixture(storage);
    const currentInput = { scope: f.group, ...source };
    expect(f.store.list(f.one, now)).toEqual([
      expect.objectContaining({ id: first.id, text: null, state: 'cancelled' }),
      expect.objectContaining({ id: second.id, text: fields.text, state: 'pending' }),
    ]);
    expect(f.store.replay(f.one, currentInput, now + reminderStatusMs - 1)?.state).toBe(
      'cancelled',
    );
    expect(f.store.create(f.one, currentInput, fields, now + reminderStatusMs)).toBeNull();
    expect(f.store.list(f.one, now + reminderStatusMs).some(({ id }) => id === first.id)).toBe(
      false,
    );
    f.life.deleteData(f.life.owner(f.one.scope.chatId, ownerId), f.one.scope.generation);
    const fresh = f.life.decide(f.life.owner(f.one.scope.chatId, ownerId), 'new');
    expect(f.store.list({ userId: f.one.userId, scope: fresh }, now + reminderStatusMs)).toEqual(
      [],
    );
  } finally {
    await storage.close();
    files.cleanup();
  }
});

test('черновик закрывается на точной границе и разовая зона остаётся у записи', async () => {
  const storage = await openStorage(':memory:');
  try {
    const f = await fixture(storage);
    const input = { scope: f.one.scope, ...source };
    const draft = created(
      f.store.create(
        f.one,
        input,
        {
          draft: {
            needs: 'zone',
            schedule: { kind: 'local', date: 'завтра', hour: 18, minute: 0 },
          },
          text: fields.text,
        },
        now,
      ),
    );
    expect(f.store.list(f.one, now + reminderGraceMs - 1)[0]?.id).toBe(draft.id);
    expect(f.store.list(f.one, now + reminderGraceMs - 1, 'cancellable')[0]?.id).toBe(draft.id);
    expect(f.store.list(f.one, now + reminderGraceMs, 'cancellable')).toEqual([]);
    expect(
      f.store.revise(f.one, { ...input, messageId: '2' }, draft.id, fields, now + reminderGraceMs),
    ).toBeNull();
    expect(f.store.list(f.one, now + reminderGraceMs)).toEqual([]);
    expect(f.store.create(f.one, input, fields, now + reminderGraceMs)).toBeNull();
    f.store.timezone(f.one, 'UTC');
    const item = created(f.store.create(f.one, { ...input, messageId: '3' }, fields, now));
    expect(item.timezone).toBe('Europe/Moscow');
    expect(f.store.timezone(f.one)).toBe('UTC');
  } finally {
    await storage.close();
  }
});

test('захват конкурирующими исполнителями, отмена и подтверждение частей согласованы', async () => {
  const files = storageFixture();
  const a = await openStorage(files.path),
    b = await openStorage(files.path);
  try {
    const f = await fixture(a),
      rival = reminderStore(b);
    const item = created(f.store.create(f.one, { scope: f.one.scope, ...source }, fields, now));
    const chunks = () => ['Первая', 'Вторая'];
    const lease = f.store.claimDelivery(dueAt, chunks)!;
    expect(rival.claimDelivery(dueAt, chunks)).toBeUndefined();
    const first = f.store.getPart(lease, dueAt)!;
    expect(f.store.list(f.one, dueAt, 'cancellable').map(({ id }) => id)).toEqual([item.id]);
    expect(f.store.beginPart(lease, first, dueAt)).toBe(true);
    expect(f.store.list(f.one, dueAt, 'cancellable')).toEqual([]);
    expect(f.store.cancel(f.one, item.id, dueAt)).toBe('sending');
    f.store.receipt(lease, first, '101');
    expect(f.store.settle(lease, first, 'delivered', dueAt)).toBe(true);
    const second = f.store.getPart(lease, dueAt)!;
    expect(second.send_id).not.toBe(first.send_id);
    expect(f.store.beginPart(lease, second, dueAt)).toBe(true);
    expect(f.store.settle(lease, second, 'unknown', dueAt)).toBe(false);
    expect(f.store.list(f.one, dueAt, 'cancellable')).toEqual([]);
    expect(f.store.cancel(f.one, item.id, dueAt)).toBe('unknown');
    expect(rival.claimDelivery(dueAt + 30_000, chunks)).toBeUndefined();
    expect(f.store.list(f.one, dueAt + reminderGraceMs)[0]?.state).toBe('pending');
    expect(f.store.list(f.one, dueAt + reminderGraceMs + 1)[0]).toMatchObject({
      state: 'unknown',
      text: null,
    });
  } finally {
    await a.close();
    await b.close();
    files.cleanup();
  }
});

test('отказ и неопределённость подтверждения различаются после повторного открытия базы', async () => {
  const files = storageFixture();
  let storage = await openStorage(files.path);
  try {
    let f = await fixture(storage);
    const ids = (['failed', 'unknown'] as const).map((outcome, index) => {
      const item = created(
        f.store.create(
          f.one,
          { ...source, scope: f.group, messageId: String(index + 1) },
          { ...fields, scheduleKey: 'relative:1', text: fields.text + ' ' + index },
          now,
        ),
      );
      const lease = f.store.claimConfirmation(f.one, item.id, now)!;
      const part = f.store.getPart(lease, now)!;
      expect(f.store.beginPart(lease, part, now)).toBe(true);
      if (outcome === 'unknown') f.store.receipt(lease, part, '101');
      expect(f.store.settle(lease, part, outcome, now)).toBe(false);
      return item.id;
    });
    await storage.close();
    storage = await openStorage(files.path);
    f = await fixture(storage);
    const db = new Database(files.path, { readonly: true, fileMustExist: true });
    try {
      expect(
        db
          .prepare(
            `SELECT r.id,r.due_at,r.schedule_key,p.state,p.definite_failure,p.receipt
           FROM personal_reminders r JOIN personal_reminder_parts p ON p.reminder_id=r.id
           ORDER BY r.id`,
          )
          .all(),
      ).toEqual([
        {
          id: ids[0],
          due_at: dueAt,
          schedule_key: 'relative:1',
          state: 'ready',
          definite_failure: 1,
          receipt: null,
        },
        {
          id: ids[1],
          due_at: dueAt,
          schedule_key: 'relative:1',
          state: 'unknown',
          definite_failure: 0,
          receipt: '101',
        },
      ]);
      expect(f.store.cancel(f.one, ids[0]!, now)).toBe('cancelled');
      expect(
        db
          .prepare('SELECT text,schedule_key,hint_claimed FROM personal_reminders WHERE id=?')
          .get(ids[0]),
      ).toEqual({ text: null, schedule_key: null, hint_claimed: 0 });
      expect(
        db
          .prepare('SELECT count(*) FROM personal_reminder_parts WHERE reminder_id=?')
          .pluck()
          .get(ids[0]),
      ).toBe(0);
    } finally {
      db.close();
    }
  } finally {
    await storage.close();
    files.cleanup();
  }
});

test('новое событие привязывается к первому сроку в общей БД, сохраняются разные сроки и авторы', async () => {
  const files = storageFixture();
  const a = await openStorage(files.path),
    b = await openStorage(files.path);
  try {
    const first = await fixture(a);
    const second = await fixture(b);
    const after = now + 20_000;
    const schedule = { ...fields, scheduleKey: 'relative:1' };
    const item = created(
      first.store.create(first.one, { ...source, scope: first.group }, schedule, now),
    );
    const repeated = { scope: second.one.scope, messageId: '1', originAt: after };
    expect(
      second.store.create(second.one, repeated, { ...schedule, dueAt: after + 60_000 }, after),
    ).toMatchObject({
      kind: 'existing',
      item: { id: item.id, dueAt },
    });
    expect(second.store.replay(second.one, repeated, after)?.id).toBe(item.id);
    expect(second.store.list(second.one, after)).toEqual([item]);
    expect(
      created(
        second.store.create(
          second.one,
          { ...repeated, messageId: '2' },
          { ...fields, scheduleKey: 'relative:5', dueAt: after + 300_000 },
          after,
        ),
      ),
    ).toMatchObject({ dueAt: after + 300_000 });
    expect(
      created(
        second.store.create(second.two, { ...repeated, scope: second.two.scope }, schedule, after),
      ).id,
    ).not.toBe(item.id);
  } finally {
    await a.close();
    await b.close();
    files.cleanup();
  }
});

test('повтор в восстановленной беседе не прячет напоминание из другой беседы', async () => {
  const storage = await openStorage(':memory:');
  try {
    const f = await fixture(storage);
    const secondChat = 'vk:2000000042';
    await f.life.verify(secondChat);
    const secondScope = f.life.admissionScope(secondChat);
    const schedule = { ...fields, scheduleKey: 'relative:1' };
    const original = created(f.store.create(f.one, { ...source, scope: f.group }, schedule, now));
    const old = created(
      f.store.create(
        f.one,
        { ...source, scope: secondScope },
        { ...schedule, text: 'старое поручение' },
        now,
      ),
    );
    expect(old.id).toBeGreaterThan(original.id);
    await f.life.verify(secondChat, 'observation_lost');
    const recovered = await f.life.recover(
      f.life.recoveryCandidate(secondChat)!,
      true,
      async () => true,
      () => true,
    );
    expect(recovered?.generation).toBe(secondScope.generation);
    expect(f.store.inspectConfirmation(f.one, old.id, now)).toBeUndefined();

    const after = now + 20_000;
    const repeated = { scope: recovered!, messageId: '2', originAt: after };
    const result = f.store.create(f.one, repeated, { ...schedule, dueAt: dueAt + 20_000 }, after);
    expect(result).toMatchObject({ kind: 'existing', item: { id: original.id, dueAt } });
    expect(f.store.replay(f.one, repeated, after)?.id).toBe(original.id);
    expect(f.store.list(f.one, after).map(({ id }) => id)).toEqual([original.id]);

    const parts = (text: string) => [text];
    const delivery = f.store.claimDelivery(dueAt, parts)!;
    expect(delivery.id).toBe(original.id);
    const part = f.store.getPart(delivery, dueAt)!;
    expect(f.store.beginPart(delivery, part, dueAt)).toBe(true);
    expect(f.store.settle(delivery, part, 'delivered', dueAt)).toBe(false);
    expect(f.store.claimDelivery(dueAt, parts)).toBeUndefined();
  } finally {
    await storage.close();
  }
});

test('неполное условие старого задания оставляет выбор владельцу и сохраняет привязки прежних событий', async () => {
  const storage = await openStorage(':memory:');
  try {
    const f = await fixture(storage);
    const input = { scope: f.group, ...source };
    const known = { ...fields, scheduleKey: 'relative:1' };
    const modern = created(f.store.create(f.one, input, known, now));
    const legacy = created(f.store.create(f.one, { ...input, messageId: '2' }, fields, now));
    const newEvent = { ...input, messageId: '3' };
    expect(f.store.create(f.one, newEvent, known, now)).toEqual({
      kind: 'choose',
      items: [modern, legacy],
    });
    expect(f.store.create(f.one, input, known, now)).toEqual({ kind: 'existing', item: modern });
    expect(f.store.cancel(f.one, modern.id, now)).toBe('cancelled');
    expect(f.store.create(f.one, newEvent, known, now)).toEqual({
      kind: 'choose',
      items: [legacy],
    });
    expect(f.store.replay(f.one, newEvent, now)).toBeUndefined();
    expect(f.store.list(f.one, now).map(({ id }) => id)).toEqual([modern.id, legacy.id]);
  } finally {
    await storage.close();
  }
});

test('одно событие копирования при двух обращениях создаёт одну копию с собственным ключом', async () => {
  const files = storageFixture();
  const a = await openStorage(files.path),
    b = await openStorage(files.path);
  try {
    const first = await fixture(a);
    const second = await fixture(b);
    const schedule = { ...fields, scheduleKey: 'relative:1' };
    const original = created(
      first.store.create(first.one, { ...source, scope: first.group }, schedule, now),
    );
    const copyEvent = { scope: first.one.scope, messageId: '2', originAt: now };
    const confirm = (text: string, at: number, zone: string, id: number) => [
      String(id) + ' ' + text + ' ' + at + ' ' + zone,
    ];
    const result = first.store.copy(first.one, copyEvent, original.id, () => now, confirm);
    expect(result).toMatchObject({
      kind: 'created',
      item: { dueAt, text: fields.text, timezone: fields.timezone },
    });
    if (result?.kind !== 'created') throw Error('Ожидалась копия');
    const copy = result.item;
    const repeated = { ...copyEvent, scope: second.one.scope };
    expect(second.store.copy(second.one, repeated, original.id, () => now, confirm)).toEqual({
      kind: 'replayed',
    });
    expect(second.store.replay(second.one, repeated, now)?.id).toBe(copy.id);
    expect(copy.id).not.toBe(original.id);
    const request = { ...repeated, messageId: '3' };
    expect(second.store.create(second.one, request, schedule, now)).toMatchObject({
      kind: 'choose',
      items: [{ id: original.id }, { id: copy.id }],
    });
    expect(second.store.copy(second.one, request, original.id, () => dueAt, confirm)).toMatchObject(
      {
        kind: 'unavailable',
        deadlineReached: true,
      },
    );
    expect(second.store.list(second.one, now).map(({ id }) => id)).toEqual([original.id, copy.id]);
    const originalLease = first.store.claimConfirmation(first.one, original.id, now)!;
    const copyLease = second.store.claimConfirmation(second.one, copy.id, now)!;
    expect(first.store.getPart(originalLease, now)?.send_id).not.toBe(
      second.store.getPart(copyLease, now)?.send_id,
    );
    expect(second.store.getPart(copyLease, now)?.text.startsWith(`${copy.id} `)).toBe(true);
  } finally {
    await a.close();
    await b.close();
    files.cleanup();
  }
});

test('достоверный отказ допускает повтор на границе срока до начала доставки', async () => {
  const storage = await openStorage(':memory:');
  try {
    const f = await fixture(storage);
    const item = created(f.store.create(f.one, { ...source, scope: f.one.scope }, fields, now));
    const initial = f.store.claimConfirmation(f.one, item.id, now)!;
    const part = f.store.getPart(initial, now)!;
    expect(f.store.beginPart(initial, part, now)).toBe(true);
    expect(f.store.settle(initial, part, 'failed', now)).toBe(false);
    const retry = f.store.claimConfirmation(f.one, item.id, dueAt, true)!;
    expect(f.store.getPart(retry, dueAt)?.send_id).toBe(part.send_id);
    expect(f.store.settle(retry, part, 'failed', dueAt)).toBe(false);
    const delivery = f.store.claimDelivery(dueAt, (text) => [text])!;
    expect(f.store.beginPart(delivery, f.store.getPart(delivery, dueAt)!, dueAt)).toBe(true);
    expect(f.store.claimConfirmation(f.one, item.id, dueAt, true)).toBeUndefined();
    expect(f.store.inspectConfirmation(f.one, item.id, dueAt)?.item.deliveryStarted).toBe(true);
  } finally {
    await storage.close();
  }
});

test('привязка вопроса к версии черновика переживает перезапуск и защищает от поздних ответов', async () => {
  const files = storageFixture();
  let storage = await openStorage(files.path);
  try {
    let f = await fixture(storage);
    const draft = { text: 'забрать посылку', draft: { needs: 'time' as const } };
    const item = created(f.store.create(f.one, { scope: f.one.scope, ...source }, draft, now));
    const first = f.store.beginPrompt(f.one, item.id, item.promptRevision, now)!;
    const next = f.store.revise(
      f.one,
      { scope: f.one.scope, messageId: '2', originAt: now },
      item.id,
      draft,
      now,
    )!;
    const version = f.store.beginPrompt(f.one, item.id, next.promptRevision, now)!;
    f.store.confirmPrompt(f.one, item.id, version, '15', now);
    f.store.confirmPrompt(f.one, item.id, first, '10', now);
    await storage.close();
    storage = await openStorage(files.path);
    f = await fixture(storage);
    const origin = { scope: f.one.scope, messageId: '3', originAt: now };
    expect(f.store.matchReply(f.one, origin, 'time', '10', now)).toBeUndefined();
    expect(
      f.store.matchReply(f.two, { ...origin, scope: f.two.scope }, 'time', '15', now),
    ).toBeUndefined();
    expect(f.store.matchReply(f.one, origin, 'time', '15', now + reminderGraceMs)).toBeUndefined();
    const expected = f.store.matchReply(f.one, origin, 'time', '15', now);
    expect(expected).toEqual({ id: item.id, revision: version });
    const reply = {
      expected: expected!,
      value: { field: 'time' as const, input: '13:00' },
      replyTo: '15',
    };
    expect(
      f.store.applyReply(
        f.one,
        origin,
        reply,
        () => fields,
        () => now,
      )?.kind,
    ).toBe('updated');
    expect(
      f.store.applyReply(
        f.one,
        { ...origin, messageId: '4' },
        reply,
        () => fields,
        () => now,
      ),
    ).toBeUndefined();
    expect(
      f.store.applyReply(
        f.one,
        origin,
        reply,
        () => fields,
        () => now,
      ),
    ).toBeUndefined();
  } finally {
    await storage.close();
    files.cleanup();
  }
});

test('существующий черновик версии 69 допускает отдельную реплику после миграции', async () => {
  const files = storageFixture();
  let storage = await openStorage(files.path);
  try {
    const f = await fixture(storage);
    const item = created(
      f.store.create(
        f.one,
        { scope: f.one.scope, ...source },
        { draft: { needs: 'zone' }, text: 'взять билет' },
        now,
      ),
    );
    await storage.close();
    const db = new Database(files.path);
    removeRecapRequestSchema(db);
    db.exec('DROP TABLE personal_reminder_prompts; DELETE FROM schema_migrations WHERE version=70');
    db.close();
    storage = await openStorage(files.path);
    const g = await fixture(storage);
    const origin = { scope: g.one.scope, messageId: '2', originAt: now };
    const expected = g.store.matchReply(g.one, origin, 'zone', undefined, now);
    expect(expected).toEqual({ id: item.id, revision: 0 });
    expect(
      g.store.applyReply(
        g.one,
        origin,
        { expected: expected!, value: { field: 'zone', input: 'Europe/Moscow' } },
        () => fields,
        () => now,
      )?.kind,
    ).toBe('updated');
  } finally {
    await storage.close();
    files.cleanup();
  }
});

test('500 кодовых точек и десять мест, включая черновик, действуют внутри транзакции', async () => {
  const files = storageFixture();
  const storage = await openStorage(files.path);
  try {
    const { store, one } = await fixture(storage);
    const origin = (n: number) => ({ scope: one.scope, originAt: now, messageId: String(n) });
    const text = 'я🙂'.repeat(250);
    expect(() => store.create(one, origin(1), { ...fields, text: text + 'ю' }, now)).toThrow('500');
    const draft = created(
      store.create(one, origin(1), { draft: { needs: 'text' }, text: '' }, now),
    );
    for (let n = 2; n <= 10; n++) created(store.create(one, origin(n), { ...fields, text }, now));
    expect(store.create(one, origin(10), fields, now)?.kind).toBe('existing');
    expect(() =>
      store.copy(
        one,
        origin(11),
        draft.id + 1,
        () => now,
        () => ['копия'],
      ),
    ).toThrow('лимит');
    expect(() =>
      store.revise(one, origin(12), draft.id, { ...fields, text: text + 'а' }, now),
    ).toThrow('500');
    expect(store.revise(one, origin(12), draft.id, { ...fields, text }, now)?.state).toBe(
      'pending',
    );
    expect(() => store.create(one, origin(13), fields, now)).toThrow('лимит');
    store.cancel(one, draft.id, now);
    expect(store.create(one, origin(13), fields, now)?.kind).toBe('created');
  } finally {
    await storage.close();
    files.cleanup();
  }
});

test('общая квота после открытия двумя соединениями, старые длинные назначения и истечение черновика', async () => {
  const files = storageFixture();
  const first = await openStorage(files.path),
    second = await openStorage(files.path);
  try {
    const a = await fixture(first),
      b = await fixture(second);
    const origin = (n: number) => ({ scope: a.one.scope, messageId: 'p' + n, originAt: now });
    for (let i = 0; i < 9; i++) created(a.store.create(a.one, origin(i), fields, now));
    expect(() =>
      b.store.group.save(
        b.group,
        b.one.userId,
        'g',
        now,
        { ...fields, text: '🙂'.repeat(501) },
        now,
        10,
      ),
    ).toThrow('500');
    expect(
      b.store.group.save(
        b.group,
        b.one.userId,
        'g',
        now,
        { draft: { needs: 'time' }, text: '🙂'.repeat(500) },
        now,
        10,
      )?.kind,
    ).toBe('saved');
    expect(() => a.store.create(a.one, origin(9), fields, now)).toThrow('лимит');
    expect(b.store.group.save(b.group, b.one.userId, 'g', now, fields, now, 10)?.kind).toBe(
      'replay',
    );
    const db = new Database(files.path);
    try {
      const legacy = 'я'.repeat(600);
      db.prepare('UPDATE personal_reminders SET text=?,due_at=?, next_at=?').run(
        legacy,
        now + 3600000,
        now + 3600000,
      );
      expect(a.store.create(a.one, origin(9), fields, now + reminderGraceMs)?.kind).toBe('created');
      expect(
        a.store.list(a.one, now + reminderGraceMs).filter((r) => r.text === legacy),
      ).toHaveLength(9);
      const lease = a.store.claimDelivery(now + 3600000, (t) => [t])!;
      expect(a.store.getPart(lease, now + 3600000)?.text).toBe(legacy);
    } finally {
      db.close();
    }
  } finally {
    await second.close();
    await first.close();
    files.cleanup();
  }
});

test('после обновления все одиннадцать прежних заданий читаются, доставляются и отменяются', async () => {
  const files = storageFixture();
  let storage: Awaited<ReturnType<typeof openStorage>> | undefined;
  try {
    const db = new Database(files.path);
    const legacy = 'старое длинное поручение '.repeat(40).trim();
    try {
      migrate(db, migrations.slice(0, 79));
      db.exec(
        "INSERT INTO chat_connections(chat_id,generation,revision,state) VALUES ('vk:41',1,0,'active'); UPDATE lifecycle_clock SET value=1",
      );
      const insert = db.prepare(
        "INSERT INTO personal_reminders(chat_id,generation,origin_at,text,state,due_at,next_at,timezone,confirmation) VALUES(?,?,?,?,'pending',?,?,'UTC','delivered')",
      );
      for (let i = 0; i < 11; i++) insert.run('vk:41', 1, now, legacy, dueAt, dueAt);
    } finally {
      db.close();
    }
    storage = await openStorage(files.path);
    const after = await fixture(storage);
    expect(after.store.list(after.one, now)).toHaveLength(11);
    expect(() =>
      after.store.create(after.one, { scope: after.one.scope, ...source }, fields, now),
    ).toThrow('лимит');
    const first = after.store.claimDelivery(dueAt, (t) => [t])!;
    expect(after.store.getPart(first, dueAt)?.text).toBe(legacy);
    for (const item of after.store.list(after.one, now).slice(1))
      expect(after.store.cancel(after.one, item.id, now)).toBe('cancelled');
    expect(
      after.store.create(after.one, { scope: after.one.scope, ...source }, fields, now)?.kind,
    ).toBe('created');
  } finally {
    await storage?.close();
    files.cleanup();
  }
});

test('после перезапуска отменённая общая отправка не возвращается, разрешена одна отмена', async () => {
  const files = storageFixture();
  let storage = await openStorage(files.path);
  try {
    const f = await fixture(storage);
    for (const scope of [f.one.scope, { ...f.group }]) {
      expect(() => f.store.group.save(scope, f.two.userId, 'all', now, fields, now, 10)).toThrow();
    }
    const result = f.store.group.save(f.group, f.one.userId, 'all', now, fields, now, 10);
    if (result?.kind !== 'saved') throw Error('Ожидалось назначение');
    expect(f.store.group.cancelBroadcast(f.group, result.id, now)).toBe(true);
    expect(f.store.group.cancelBroadcast(f.group, result.id, now)).toBe(false);
    await storage.close();
    storage = await openStorage(files.path);
    const restored = await fixture(storage);
    expect(restored.store.group.next(dueAt)).toBeUndefined();
  } finally {
    await storage.close();
    files.cleanup();
  }
});
