import { expect, test, vi } from 'vitest';
import { fixture, answer, until, peer } from './helpers/application-response-fixture';

test('в личке словесная просьба создаёт ровно одно личное напоминание с исходным текстом', async () => {
  const argument = 'через 20 минут взять документы';
  const complete = vi.fn(async () => ({
    ...answer,
    text: JSON.stringify({ action: 'reminderCreate', evidence: 'поставь напоминание', argument }),
  }));
  const app = await fixture({ commandChoiceClient: { complete } });
  try {
    const id = app.submit('поставь напоминание ' + argument, 41, undefined, 41);
    await until(() => expect(app.sends.at(-1)?.text).toContain('взять документы'));
    expect(app.sends.every((row) => row.peer_id === 41)).toBe(true);
    expect(app.db.prepare('SELECT text,state FROM personal_reminders').all()).toEqual([
      { text: 'взять документы', state: 'pending' },
    ]);
    expect(app.db.prepare('SELECT count(*) FROM group_reminders').pluck().get()).toBe(0);
    expect(
      app.db
        .prepare(
          "SELECT count(*) FROM messages WHERE chat_id='vk:41' AND platform_message_id=? AND role='user'",
        )
        .pluck()
        .get(String(id)),
    ).toBe(1);
    expect(app.complete).not.toHaveBeenCalled();
  } finally {
    await app.close();
  }
});

test('словесное общее напоминание получает назначенная группа, чужая отмена его не трогает', async () => {
  const complete = vi
    .fn()
    .mockResolvedValueOnce({
      ...answer,
      text: JSON.stringify({
        action: 'groupReminderCreate',
        evidence: 'напомни всем',
        argument: 'через 20 минут про созвон',
      }),
    })
    .mockResolvedValueOnce({
      ...answer,
      text: JSON.stringify({
        action: 'localReminderCancel',
        evidence: 'отмени моё напоминание здесь',
        argument: '1',
      }),
    })
    .mockResolvedValueOnce({
      ...answer,
      text: JSON.stringify({
        action: 'groupReminderChange',
        evidence: 'уточни общее напоминание',
        argument: '11 в 18:00',
      }),
    });
  const app = await fixture({ commandChoiceClient: { complete }, massMentions: true });
  try {
    await app.storage.authorization.transaction(app.scope, (tx) =>
      tx.grant({ userId: 'vk:41', basis: 'explicit', grantedAt: app.start, grantedBy: 'vk:73' }),
    );
    app.submit('[club314|Пенёк] напомни всем через 20 минут про созвон', 41);
    await until(() => expect(app.sends.at(-1)?.text).toContain('Напомню всей беседе'));
    expect(app.sends.at(-1)?.peer_id).toBe(peer);
    app.at(3000);
    app.submit('[club314|Пенёк] отмени моё напоминание здесь номер 1', 42);
    await until(() => expect(app.sends.at(-1)?.text).toContain('Не нашёл такого активного'));
    app.at(6000);
    app.submit('[club314|Пенёк] уточни общее напоминание 11 в 18:00', 41);
    await until(() => expect(app.sends.at(-1)?.text).toContain('Не нашёл у вас такого черновика'));
    expect(app.sends.at(-1)?.peer_id).toBe(peer);
    expect(app.db.prepare('SELECT state FROM group_reminders').pluck().all()).toEqual(['pending']);
    expect(app.db.prepare('SELECT count(*) FROM personal_reminders').pluck().get()).toBe(0);
    expect(app.complete).not.toHaveBeenCalled();
  } finally {
    await app.close();
  }
});
