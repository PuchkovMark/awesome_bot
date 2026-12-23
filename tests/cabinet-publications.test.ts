import { expect, test } from 'vitest';
import { controlFixture } from './helpers/cabinet-controls';
test('напоминание содержит задачу и срок в часовом поясе беседы', async () => {
  let allowed = false;
  const { storage, save, db } = await controlFixture({
    massMention: async () => allowed,
    responseLimit: 8,
  });
  try {
    const q = { kind: 'reminder', at: '2032-06-01T11:00', text: 'Встреча', draft: null } as const;
    expect(await save(q, true)).toBe('noMention');
    allowed = true;
    expect(await save(q, true)).toBe('done');
    expect(db.prepare('SELECT state,text,due_at FROM group_reminders').all()).toEqual([
      { state: 'pending', text: 'Встреча', due_at: Date.UTC(2032, 5, 1, 8) },
    ]);
  } finally {
    await storage.close();
  }
});

test('один предел Unicode, квота автора, неверный срок, режим и недоступность проверки VK', async () => {
  let available = false;
  const f = await controlFixture({
    responseLimit: 80,
    massMention: async () => {
      if (!available) throw Error('обрыв');
      return true;
    },
  });
  try {
    const q = {
      kind: 'reminder',
      text: '  ' + '🌲'.repeat(500) + '  ',
      at: '2032-06-01T11:00',
      draft: null,
    } as const;
    expect(await f.save(q, true)).toBe('checkMention');
    available = true;
    expect(await f.save({ ...q, text: q.text + 'я' }, true)).toBe('tooLong');
    expect(await f.save({ ...q, at: '2001-01-01T00:00' }, true)).toBe('invalidTime');
    const old = await f.read();
    expect(await f.save({ kind: 'timezone', value: 'UTC' })).toBe('done');
    expect(
      await f.call(
        f.actor,
        {
          ...f.target,
          operation: 'local_prepare',
          requestId: 'a'.repeat(32),
          expected: old.token,
          ticket: null,
          action: q,
        },
        f.session,
      ),
    ).toMatchObject({ value: { result: 'conflict' } });
    expect(await f.save({ kind: 'mode', mode: 'silent' })).toBe('done');
    expect(await f.save(q, true)).toBe('silent');
    expect(await f.save({ kind: 'mode', mode: 'normal' })).toBe('done');
    for (let i = 0; i < 10; i++) expect(await f.save(q, true)).toBe('done');
    expect(await f.save(q, true)).toBe('quota');
    expect(
      f.db.prepare('SELECT count(*) FROM group_reminders WHERE length(text)=500').pluck().get(),
    ).toBe(10);
  } finally {
    await f.storage.close();
  }
});
