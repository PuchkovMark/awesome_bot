import { test, expect, vi } from 'vitest';
import { fixture, answer, until } from './helpers/application-response-fixture';
import { commandCatalog } from '../src/app/command-catalog';
import { commandChoice } from '../src/core/agent-loop/command-choice';
import { chatControlStore } from '../src/storage/chat-control-store';
test('при неверной роли, цитировании и запрете модель не может включить режим', () => {
  for (const [role, text] of [
    ['member', 'включи активный режим'],
    ['admin', 'цитата «включи активный режим»'],
    ['admin', 'не включи активный режим'],
  ] as const) {
    expect(
      commandChoice(
        JSON.stringify({ action: 'modeActive', evidence: 'включи активный режим' }),
        text,
        commandCatalog(role, true),
      ),
    ).toBeUndefined();
  }
});
test('посторонняя дата и просьба об объяснении не меняют данные даже при ошибке модели', () => {
  const actions = commandCatalog('admin', true);
  for (const evidence of [
    'у меня встреча 12 мая',
    'мой друг родился 12 мая',
    'мой день рождения 3 марта, а у сестры 12 мая',
    'мой др 12 маяков',
  ]) {
    expect(
      commandChoice(
        JSON.stringify({ action: 'birthdaySet', evidence, argument: '12 мая' }),
        evidence,
        actions,
      ),
    ).toBeUndefined();
  }
  for (const evidence of ['как включить активный режим', 'включи активный режим, передумал.']) {
    expect(
      commandChoice(JSON.stringify({ action: 'modeActive', evidence }), evidence, actions),
    ).toBeUndefined();
  }
});

test('слова администратора и явная команда меняют режим тем же обработчиком', async () => {
  const complete = vi.fn(async () => ({
    ...answer,
    text: JSON.stringify({ action: 'modeActive', evidence: 'активный режим' }),
  }));
  const app = await fixture({ commandChoiceClient: { complete } });
  try {
    await app.storage.authorization.transaction(app.scope, (tx) =>
      tx.grant({ userId: 'vk:41', basis: 'explicit', grantedAt: app.start, grantedBy: 'vk:73' }),
    );
    app.submit('[club314|Пенёк] переключи в активный режим', 41);
    await until(() => expect(chatControlStore(app.storage).read(app.scope).mode).toBe('active'));
    await until(() => expect(app.sends.some((row) => row.text.includes('активный'))).toBe(true));
    expect(app.complete).not.toHaveBeenCalled();
  } finally {
    await app.close();
  }
});
test('в молчаливой беседе принимается только служебное обращение с правами и без истории', async () => {
  const complete = vi.fn(async () => ({
    ...answer,
    text: JSON.stringify({ action: 'modeNormal', evidence: 'верни нормальный режим' }),
  }));
  const app = await fixture({ commandChoiceClient: { complete } });
  try {
    await app.storage.authorization.transaction(app.scope, (tx) =>
      tx.grant({ userId: 'vk:41', basis: 'explicit', grantedAt: app.start, grantedBy: 'vk:73' }),
    );
    const mode = () => chatControlStore(app.storage).read(app.scope).mode;
    app.submit('/режим молчаливый', 41);
    await until(() => expect(mode()).toBe('silent'));
    await app.journaled(app.submit('[club314|Пенёк] верни нормальный режим', 42));
    await app.journaled(app.submit('посторонняя реплика', 41));
    expect(mode()).toBe('silent');
    app.submit('[club314|Пенёк] верни нормальный режим', 41);
    await until(() => expect(mode()).toBe('normal'));
    expect(complete).toHaveBeenCalledOnce();
    expect(JSON.stringify(complete.mock.calls)).not.toContain('посторонняя реплика');
    expect(app.complete).not.toHaveBeenCalled();
  } finally {
    await app.close();
  }
});

test('переход в молчаливый режим подтверждается после остановки обычных заданий', async () => {
  const complete = vi.fn(async () => ({
    ...answer,
    text: JSON.stringify({ action: 'modeSilent', evidence: 'молчаливый режим' }),
  }));
  const app = await fixture({ commandChoiceClient: { complete } });
  try {
    await app.storage.authorization.transaction(app.scope, (tx) =>
      tx.grant({ userId: 'vk:41', basis: 'explicit', grantedAt: app.start, grantedBy: 'vk:73' }),
    );
    app.submit('[club314|Пенёк] включи молчаливый режим', 41);
    await until(() => expect(chatControlStore(app.storage).read(app.scope).mode).toBe('silent'));
    await until(() =>
      expect(app.sends.filter((row) => row.text.includes('молчаливый'))).toHaveLength(1),
    );
    expect(app.complete).not.toHaveBeenCalled();
  } finally {
    await app.close();
  }
});

test.each([
  ['grant', 'назначь администратором Пенька', '«[id3000000042|Саша]»'],
  ['grant', 'назначь администратором Пенька', '«см. @id3000000042 »'],
  ['grant', 'назначь администратором Пенька', '«у нас @id42 ответил»'],
  ['grant', 'назначь администратором Пенька', '«слова Павла» @id42'],
  ['remove', 'сними права администратора Пенька', '«[id3000000042|Саша]»'],
  ['remove', 'сними права администратора Пенька', '«у нас @id42 ответил»'],
  ['remove', 'сними права администратора Пенька', '«слова Павла» @id42'],
  ['remove', 'сними права администратора Пенька', '\n> @id3000000042'],
  ['grant', 'назначь администратором Пенька', '[id3000000042|Саша]'],
] as const)(
  'для %s просьба «%s Павла» не выбирает адресата из %s',
  async (action, evidence, extra) => {
    const complete = vi.fn(async () => ({
      ...answer,
      text: JSON.stringify({ action, evidence, argument: 'Павла' }),
    }));
    const app = await fixture({
      commandChoiceClient: { complete },
      greetings: { members: [41, 42, 3_000_000_042] },
    });
    try {
      await app.storage.authorization.transaction(app.scope, (tx) => {
        tx.grant({ userId: 'vk:41', basis: 'explicit', grantedAt: app.start, grantedBy: 'vk:73' });
        if (action === 'remove')
          tx.grant({
            userId: extra.includes('@id42') ? 'vk:42' : 'vk:3000000042',
            basis: 'explicit',
            grantedAt: app.start,
            grantedBy: 'vk:41',
          });
      });
      const grants = () => app.db.prepare('SELECT * FROM bot_admin_grants ORDER BY user_id').all();
      const before = grants();
      const id = app.submit('[club314|Пенёк] ' + evidence + ' Павла. Прошлое сообщение ' + extra);
      await until(() => expect(app.sends.length).toBeGreaterThan(0));
      expect(grants()).toEqual(before);
      expect(app.sends.at(-1)?.text).toContain('Укажите одного участника');
      expect(app.sends.map((send) => `vk:${send.peer_id}`)).toEqual([app.scope.chatId]);
      app.replay(id);
      await app.journaled(app.submit('Смотрю результат', 42));
      expect(grants()).toEqual(before);
      expect(complete).toHaveBeenCalledOnce();
    } finally {
      await app.close();
    }
  },
);

for (const [action, evidence] of [
  ['grant', 'назначь администратором Пенька'],
  ['remove', 'сними права администратора Пенька'],
] as const) {
  const mention = '[id42|Саша]';
  const other = ' Павла. Прошлое сообщение ' + mention;
  test.each(['„…“', '«…»', '“…”'])(
    action + ' только в цитате %s не меняет права и не создаёт вопрос',
    async (quotes) => {
      const complete = vi.fn(async () => ({
        ...answer,
        text: JSON.stringify({ action, evidence, argument: mention }),
      }));
      const app = await fixture({
        commandChoiceClient: { complete },
        greetings: { members: [41, 42, 73] },
      });
      try {
        await app.storage.authorization.transaction(app.scope, (tx) => {
          tx.grant({
            userId: 'vk:41',
            basis: 'explicit',
            grantedAt: app.start,
            grantedBy: 'vk:73',
          });
          if (action === 'remove')
            tx.grant({
              userId: 'vk:42',
              basis: 'explicit',
              grantedAt: app.start,
              grantedBy: 'vk:41',
            });
        });
        const grants = () =>
          app.db.prepare('SELECT * FROM bot_admin_grants ORDER BY user_id').all();
        const before = grants();
        const id = app.submit('[club314|Пенёк] ' + quotes.replace('…', evidence + ' ' + mention));
        await app.published(id);
        app.replay(id);
        await app.journaled(app.submit('Смотрю результат', 42));
        expect(grants()).toEqual(before);
        expect(app.db.prepare('SELECT count(*) FROM command_requests').pluck().get()).toBe(0);
        expect(complete).toHaveBeenCalledOnce();
      } finally {
        await app.close();
      }
    },
  );
  test.each([
    [other, undefined, false, false],
    [other, mention, false, false],
    [other, 'Павла', false, false],
    [' Павла', undefined, true, false],
    ['', undefined, true, true],
    [' ' + mention, mention, false, true],
    [' ' + mention, undefined, false, true],
    [' ' + mention + '. „[id43|Павел]“', mention, false, true],
    [' ' + mention + '. „Почему не [id43|Павел]?“', mention, false, true],
  ] as const)(
    action + ' по просьбе «' + evidence + '%s», аргумент %s, ответ %s',
    async (suffix, argument, reply, allowed) => {
      const complete = vi.fn(async () => ({
        ...answer,
        text: JSON.stringify({ action, evidence, argument }),
      }));
      const app = await fixture({
        commandChoiceClient: { complete },
        greetings: { members: [41, 42, 43, 73] },
      });
      try {
        await app.storage.authorization.transaction(app.scope, (tx) => {
          for (const userId of ['vk:41', 'vk:42', 'vk:43'] as const) {
            if (userId === 'vk:41' || action === 'remove')
              tx.grant({ userId, basis: 'explicit', grantedAt: app.start, grantedBy: 'vk:73' });
          }
        });
        const grants = () =>
          app.db
            .prepare(
              "SELECT user_id FROM bot_admin_grants WHERE chat_id=? AND basis='explicit' ORDER BY user_id",
            )
            .pluck()
            .all(app.scope.chatId);
        const before = grants();
        const original = reply ? app.submit('Добрый день', 42) : undefined;
        if (original) await app.journaled(original);
        const id = app.submit(
          '[club314|Пенёк] ' + evidence + suffix,
          41,
          original ? app.message(original) : undefined,
        );
        await until(() => expect(app.sends.length).toBeGreaterThan(0));
        const expected = !allowed
          ? before
          : action === 'grant'
            ? ['vk:41', 'vk:42']
            : ['vk:41', 'vk:43'];
        expect(grants()).toEqual(expected);
        expect(app.sends[0]?.text).toContain(allowed ? '· vk:42' : 'Укажите одного участника');
        if (allowed && !reply && !argument) {
          await app.restart(true);
          expect(grants()).toEqual(expected);
        }
        app.replay(id);
        await app.journaled(app.submit('Смотрю результат', 43));
        expect(grants()).toEqual(expected);
        expect(
          app.db
            .prepare('SELECT count(*) FROM messages WHERE chat_id=? AND platform_message_id=?')
            .pluck()
            .get(app.scope.chatId, String(id)),
        ).toBe(1);
        expect(app.sends.map((s) => 'vk:' + s.peer_id)).toEqual([app.scope.chatId]);
        expect(complete).toHaveBeenCalledOnce();
      } finally {
        await app.close();
      }
    },
  );
}

test('обрезанный моделью номер не даёт прав другому участнику', async () => {
  const complete = vi.fn(async () => ({
    ...answer,
    text: JSON.stringify({
      action: 'grant',
      evidence: 'назначь администратором Пенька',
      argument: 'vk:42',
    }),
  }));
  const app = await fixture({
    commandChoiceClient: { complete },
    greetings: { members: [41, 42, 4_200_000_042] },
  });
  try {
    await app.storage.authorization.transaction(app.scope, (tx) =>
      tx.grant({ userId: 'vk:41', basis: 'explicit', grantedAt: app.start, grantedBy: 'vk:73' }),
    );
    app.submit('[club314|Пенёк] назначь администратором Пенька vk:4200000042', 41);
    await until(() => expect(app.sends.at(-1)?.text).toContain('Укажите одного участника'));
    expect(
      app.db
        .prepare("SELECT user_id FROM bot_admin_grants WHERE user_id IN ('vk:42','vk:4200000042')")
        .all(),
    ).toEqual([]);
  } finally {
    await app.close();
  }
});

test('уточнение адресата принимает длинный ID подтверждённого участника без повторного выбора модели', async () => {
  const complete = vi.fn(async () => ({
    ...answer,
    text: JSON.stringify({ action: 'grant', evidence: 'назначь администратором Пенька' }),
  }));
  const app = await fixture({
    commandChoiceClient: { complete },
    greetings: { members: [41, 73, 10_000_000_042] },
  });
  try {
    await app.storage.authorization.transaction(app.scope, (tx) =>
      tx.grant({ userId: 'vk:41', basis: 'explicit', grantedAt: app.start, grantedBy: 'vk:73' }),
    );
    app.submit('[club314|Пенёк] назначь администратором Пенька', 41);
    await until(() => expect(app.sends.at(-1)?.text).toContain('Укажите одного участника'));
    const prompt = app.message(app.sends.at(-1)!.conversation_message_id);
    app.at(3000);
    app.submit('vk:10000000042', 41, prompt);
    await until(() => expect(app.sends.at(-1)?.text).toContain('Обычное назначение выдано.'));
    expect(complete).toHaveBeenCalledOnce();
    expect(
      app.db
        .prepare('SELECT chat_id FROM bot_admin_grants WHERE user_id=?')
        .pluck()
        .all('vk:10000000042'),
    ).toEqual([app.scope.chatId]);
  } finally {
    await app.close();
  }
});

test.each([
  ['vk:42', 42],
  ['@id3000000042', 3_000_000_042],
  ['[id10000000042|Саша]', 10_000_000_042],
] as const)(
  'после изменения полномочий %s подтверждение относится к новой ревизии той же беседы',
  async (argument, target) => {
    const complete = vi
      .fn()
      .mockResolvedValueOnce({
        ...answer,
        text: JSON.stringify({
          action: 'grant',
          evidence: 'назначь администратором Пенька',
          argument,
        }),
      })
      .mockResolvedValueOnce({
        ...answer,
        text: JSON.stringify({
          action: 'remove',
          evidence: 'сними права администратора Пенька',
          argument,
        }),
      });
    const app = await fixture({
      commandChoiceClient: { complete },
      greetings: { members: [41, target, 73] },
    });
    try {
      await app.storage.authorization.transaction(app.scope, (tx) =>
        tx.grant({ userId: 'vk:41', basis: 'explicit', grantedAt: app.start, grantedBy: 'vk:73' }),
      );
      const count = () =>
        app.db
          .prepare('SELECT count(*) FROM bot_admin_grants WHERE chat_id=? AND user_id=?')
          .pluck()
          .get(app.scope.chatId, 'vk:' + target);
      expect(count()).toBe(0);
      app.submit('[club314|Пенёк] назначь администратором Пенька ' + argument, 41);
      await until(() => expect(app.sends.at(-1)?.text).toContain('Обычное назначение выдано.'));
      expect(count()).toBe(1);
      app.at(3000);
      app.submit('[club314|Пенёк] сними права администратора Пенька с ' + argument, 41);
      await until(() => expect(app.sends.at(-1)?.text).toContain('Обычное назначение снято.'));
      expect(count()).toBe(0);
      expect(app.complete).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  },
);
