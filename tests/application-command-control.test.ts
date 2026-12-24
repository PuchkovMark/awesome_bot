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

test('после изменения полномочий подтверждение относится к новой ревизии той же беседы', async () => {
  const complete = vi
    .fn()
    .mockResolvedValueOnce({
      ...answer,
      text: JSON.stringify({
        action: 'grant',
        evidence: 'назначь администратором Пенька',
        argument: 'vk:42',
      }),
    })
    .mockResolvedValueOnce({
      ...answer,
      text: JSON.stringify({
        action: 'remove',
        evidence: 'сними права администратора Пенька',
        argument: 'vk:42',
      }),
    });
  const app = await fixture({
    commandChoiceClient: { complete },
    greetings: { members: [41, 42, 73] },
  });
  try {
    await app.storage.authorization.transaction(app.scope, (tx) =>
      tx.grant({ userId: 'vk:41', basis: 'explicit', grantedAt: app.start, grantedBy: 'vk:73' }),
    );
    const count = () =>
      app.db
        .prepare("SELECT count(*) FROM bot_admin_grants WHERE chat_id=? AND user_id='vk:42'")
        .pluck()
        .get(app.scope.chatId);
    expect(count()).toBe(0);
    app.submit('[club314|Пенёк] назначь администратором Пенька vk:42', 41);
    await until(() => expect(app.sends.at(-1)?.text).toContain('Обычное назначение выдано.'));
    expect(count()).toBe(1);
    app.at(3000);
    app.submit('[club314|Пенёк] сними права администратора Пенька с vk:42', 41);
    await until(() => expect(app.sends.at(-1)?.text).toContain('Обычное назначение снято.'));
    expect(count()).toBe(0);
    expect(app.complete).not.toHaveBeenCalled();
  } finally {
    await app.close();
  }
});
