import { expect, test } from 'vitest';
import { remindersFixture, peer, until } from './helpers/application-reminders-fixture';

test('создатель бота при закрытой личке получает одно групповое @all после перезапуска', async () => {
  const f = await remindersFixture();
  const call = (name: string, args: Record<string, string>) => ({
    kind: 'tool_calls' as const,
    calls: [{ name, id: name, arguments: JSON.stringify(args) }],
    text: null,
    usage: { input: 1, output: 1 },
  });
  try {
    f.massAllowed(true);
    f.privateAccess(73, false);
    f.complete
      .mockResolvedValueOnce(call('find_tools', { query: 'create_group_reminder' }))
      .mockResolvedValueOnce(call('create_group_reminder', { text: 'созвон @online' }));
    f.send('[club314|Пенёк] Напомни всем здесь через 20 минут про созвон @online', 73, peer);
    await until(() =>
      expect(f.db.prepare('SELECT state FROM group_reminders').pluck().get()).toBe('pending'),
    );
    await until(() =>
      expect(
        f.sends.some(
          (s) =>
            s.peer_id === peer && s.text.includes('Напомню всей беседе') && !s.text.includes('@'),
        ),
      ).toBe(true),
    );
    await f.halt();
    f.at(f.origin + 20 * 60_000);
    await f.launch();
    await f.resolve(('vk:' + peer) as `vk:${number}`);
    await until(() =>
      expect(f.db.prepare('SELECT state FROM group_reminders').pluck().get()).toBe('delivered'),
    );
    expect(
      f.sends.filter((s) => s.text.startsWith('@all')).map((s) => [s.peer_id, s.text]),
    ).toEqual([[peer, '@all Напоминание.\nсозвон ＠online']]);
    const attempt = f.attempt.mock.calls.filter(
      ([method, args]) => method === 'messages.send' && String(args.message).startsWith('@all'),
    );
    expect(attempt).toHaveLength(1);
    expect(attempt[0]?.[1].disable_mentions).toBe(0);
  } finally {
    await f.close();
  }
});

function discoverAndAssign(f: Awaited<ReturnType<typeof remindersFixture>>, text: string) {
  for (const [name, args] of [
    ['find_tools', { query: 'create_group_reminder' }],
    ['create_group_reminder', { text }],
  ] as const)
    f.complete.mockResolvedValueOnce({
      kind: 'tool_calls',
      calls: [{ name, id: name, arguments: JSON.stringify(args) }],
      usage: { input: 1, output: 1 },
      text: null,
    });
}
test.each([41, peer])('одно общее напоминание после повтора и запуска, автор %i', async (actor) => {
  const f = await remindersFixture();
  try {
    f.massAllowed(true);
    f.db
      .prepare(
        "INSERT INTO bot_admin_grants(chat_id,user_id,basis,granted_at,granted_by) VALUES(?,?,'explicit',?,?)",
      )
      .run('vk:' + peer, 'vk:' + actor, f.origin, 'vk:73');
    discoverAndAssign(f, 'созвон');
    const input = f.send('[club314|Пенёк] Напомни всем через 20 минут про созвон', actor, peer);
    await until(() => expect(f.sends.length).toBeGreaterThan(0));
    expect(f.sends[0]?.text).toContain('Напомню всей беседе');
    expect(f.db.prepare('SELECT author_id,state FROM group_reminders').all()).toEqual([
      { author_id: 'vk:' + actor, state: 'pending' },
    ]);
    f.repeat(input);
    await f.halt();
    await f.launch();
    await f.resolve(`vk:${peer}`);
    f.repeat(input);
    f.at(f.origin + 20 * 60_000);
    await until(() =>
      expect(f.db.prepare('SELECT state FROM group_reminders').pluck().all()).toEqual([
        'delivered',
      ]),
    );
    expect(f.sends.filter((s) => s.text.startsWith('@all')).map((s) => s.peer_id)).toEqual([peer]);
    expect(f.db.prepare('SELECT count(*) FROM group_reminder_inputs').pluck().get()).toBe(1);
    f.send('/напомни всем через 20 минут про созвон', actor, peer);
    await until(() =>
      expect(f.db.prepare('SELECT state FROM group_reminders ORDER BY id').pluck().all()).toEqual([
        'delivered',
        'pending',
      ]),
    );
    expect(f.db.prepare('SELECT count(*) FROM group_reminder_inputs').pluck().get()).toBe(2);
  } finally {
    await f.close();
  }
});

test('сбой записи общего напоминания не оставляет задания и не объясняется правами', async () => {
  const f = await remindersFixture();
  try {
    f.massAllowed(true);
    f.db.exec(`CREATE TRIGGER fail_input BEFORE INSERT ON group_reminder_inputs
      BEGIN SELECT RAISE(ABORT, 'test'); END`);
    discoverAndAssign(f, 'созвон');
    f.send('[club314|Пенёк] Напомни всем через 20 минут про созвон', 73, peer);
    await until(() => expect(f.sends.length).toBeGreaterThan(0));
    expect(f.sends.map((s) => s.text)).toEqual([
      expect.stringContaining('Не удалось подтвердить сохранение'),
    ]);
    expect(f.db.prepare('SELECT count(*) FROM group_reminders').pluck().get()).toBe(0);
    expect(f.db.prepare('SELECT count(*) FROM group_reminder_inputs').pluck().get()).toBe(0);
  } finally {
    await f.close();
  }
});

test.each(['отозвана роль', 'отключены массовые упоминания'] as const)(
  'после назначения %s',
  async (change) => {
    const f = await remindersFixture();
    try {
      f.massAllowed(true);
      f.db
        .prepare(
          "INSERT INTO bot_admin_grants(chat_id,user_id,basis,granted_at,granted_by) VALUES(?,?,'explicit',?,?)",
        )
        .run('vk:' + peer, 'vk:41', f.origin, 'vk:73');
      discoverAndAssign(f, 'созвон');
      f.send('[club314|Пенёк] Напомни всем через 20 минут про созвон', 41, peer);
      await until(() =>
        expect(f.db.prepare('SELECT state FROM group_reminders').pluck().get()).toBe('pending'),
      );
      expect(f.db.prepare('SELECT text FROM group_reminders').pluck().get()).toBe('созвон');
      if (change === 'отозвана роль')
        f.db
          .prepare('DELETE FROM bot_admin_grants WHERE chat_id=? AND user_id=?')
          .run('vk:' + peer, 'vk:41');
      else f.massAllowed(false);
      f.at(f.origin + 20 * 60000);
      await until(() =>
        expect(f.db.prepare('SELECT state FROM group_reminders').pluck().get()).toBe('cancelled'),
      );
      expect(f.sends.filter((s) => s.text.includes('@all'))).toHaveLength(0);
    } finally {
      await f.close();
    }
  },
);
test('неизвестный исход сверяется по квитанции без повторного массового сообщения', async () => {
  const f = await remindersFixture();
  try {
    f.massAllowed(true);
    discoverAndAssign(f, 'встречу');
    f.send('[club314|Пенёк] Напомни всем через 1 минуту про встречу', 73, peer);
    await until(() =>
      expect(f.db.prepare('SELECT state FROM group_reminders').pluck().get()).toBe('pending'),
    );
    f.hide('@all');
    f.at(f.origin + 60000);
    await until(() =>
      expect(f.db.prepare('SELECT receipt FROM group_reminders').pluck().get()).toEqual(
        expect.any(String),
      ),
    );
    f.reveal();
    await f.halt();
    f.at(f.origin + 180000);
    await f.launch();
    await f.resolve(`vk:${peer}`);
    await until(() =>
      expect(f.db.prepare('SELECT state FROM group_reminders').pluck().get()).toBe('delivered'),
    );
    expect(f.sends.filter((s) => s.text.startsWith('@all'))).toHaveLength(1);
  } finally {
    await f.close();
  }
});
test('групповой черновик уточняет исходный администратор в той же беседе', async () => {
  const f = await remindersFixture();
  try {
    f.massAllowed(true);
    discoverAndAssign(f, 'созвон');
    f.send('[club314|Пенёк] Напомни всем здесь про созвон', 73, peer);
    await until(() =>
      expect(f.sends.some((s) => s.text.includes('уточни общее напоминание #'))).toBe(true),
    );
    const id = f.db.prepare('SELECT id FROM group_reminders').pluck().get();
    f.send('[club314|Пенёк] /Уточни общее напоминание #' + id + ' через 30 минут', 41, peer);
    f.send('[club314|Пенёк] /Уточни общее напоминание #' + id + ' через 20 минут', 73, peer);
    await until(() =>
      expect(f.db.prepare('SELECT state,due_at FROM group_reminders').get()).toEqual({
        state: 'pending',
        due_at: f.origin + 20 * 60000,
      }),
    );
  } finally {
    await f.close();
  }
});

test('право в другой беседе и роль администратора сообщества VK не дают группового назначения', async () => {
  const f = await remindersFixture();
  try {
    f.massAllowed(true);
    f.vkAdmin(41);
    const neighbor = await f.readyGroup(peer + 1);
    f.db
      .prepare(
        "INSERT INTO bot_admin_grants(chat_id,user_id,basis,granted_at,granted_by) VALUES(?,?,'explicit',?,?)",
      )
      .run(neighbor.chatId, 'vk:41', f.origin, 'vk:73');
    f.complete
      .mockResolvedValueOnce({
        kind: 'tool_calls',
        text: null,
        usage: { input: 1, output: 1 },
        calls: [
          {
            name: 'find_tools',
            id: 'find',
            arguments: JSON.stringify({ query: 'create_group_reminder' }),
          },
        ],
      })
      .mockImplementationOnce(async (req) => {
        expect(req.tools?.some((t) => t.name === 'create_group_reminder')).toBe(false);
        expect(
          req.messages
            .filter((m) => m.role === 'tool')
            .map((m) => m.text)
            .join(''),
        ).not.toContain('create_group_reminder');
        return {
          kind: 'tool_calls',
          text: null,
          calls: [
            {
              id: 'denied',
              name: 'create_group_reminder',
              arguments: JSON.stringify({ text: 'встречу' }),
            },
          ],
          usage: { input: 1, output: 1 },
        };
      });
    f.send('[club314|Пенёк] Напомни всем через 20 минут про встречу', 41, peer);
    await until(() =>
      expect(f.sends.some((s) => s.text.startsWith('Общее напоминание не назначено'))).toBe(true),
    );
    expect(f.db.prepare('SELECT count(*) FROM group_reminders').pluck().get()).toBe(0);
    expect(f.sends.some((s) => s.text === 'Напоминание назначено.')).toBe(false);
  } finally {
    await f.close();
  }
});
