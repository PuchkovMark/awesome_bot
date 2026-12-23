import { expect, test } from 'vitest';
import type { ChatChoice } from '../src/contracts/index';
import { messageHash } from '../src/storage/pin-requests';
import { actionFixture, actionWording, toolCall } from './helpers/application-chat-actions';
import { answer, mention, until, group } from './helpers/application-response-fixture';

type Fixture = Awaited<ReturnType<typeof actionFixture>>;
const text = 'Объявление. Начало встречи в 19 часов.';
const previous = 'Старое объявление.';
const status = { status: 'confirmed', canPin: true, targetHash: messageHash(text) } as const;
function choice(f: Fixture, user: number, index = 1): ChatChoice {
  return {
    ...f.scope,
    userId: `vk:${user}`,
    messageId: '901',
    purpose: 'pin',
    version: 1,
    index,
    eventId: 'id' + user,
    sequence: user,
  };
}
async function request(f: Fixture, operation: 'pin' | 'unpin' = 'pin', user = 41, phrase?: string) {
  const old = f.submit(previous, 42);
  await f.journaled(old);
  const source = f.submit(text, 42);
  await f.journaled(source);
  const observation = {
    ...status,
    pinned: String(operation === 'pin' ? old : source),
    previousHash: messageHash(operation === 'pin' ? previous : text),
  };
  f.answers.push(observation);
  f.complete.mockResolvedValueOnce(toolCall('request_pin', { operation }));
  const id = f.submit(
    '[club314|Пенёк] ' +
      (phrase ?? (operation === 'pin' ? 'Закрепи это сообщение' : 'Открепи сообщение')),
    user,
    f.message(source),
  );
  const trace = await f.trace(id);
  expect(trace.payload.publication.status).toBe('delivered');
  expect(f.requests.map((r) => r.kind)).toEqual(['inspect', 'publish']);
  expect(f.requests[1]?.text).toContain(text);
  if (operation === 'pin') expect(f.requests[1]?.text).toContain(previous);
  return { source, old, observation };
}
test('После закрепления редактируется только исходный запрос, с персонажем и результатом действия', async () => {
  const personaReplies = actionWording();
  const f = await actionFixture(['buttons', 'pin', 'edit'], {
    personaReplies,
    vkAdmins: [42],
    greetings: { members: [41, 42] },
  });
  try {
    const { observation } = await request(f);
    f.answers.push(observation);
    await f.choose(choice(f, 42));
    const edit = f.requests.at(-1)!;
    expect(edit).toMatchObject({
      kind: 'edit',
      target: '901',
      text: 'Сверимся!\nСообщение закреплено.',
    });
    expect(
      f.db.prepare("SELECT text FROM messages WHERE platform_message_id='901'").pluck().get(),
    ).toBe(edit.text);
    expect(personaReplies.mock.calls.at(-1)?.[0]).toMatchObject({ kind: 'action', key: edit.id });
  } finally {
    await f.close();
  }
});

test('Сбой оформления результата не повторяет закреп и не выдаёт подтверждение за подпись', async () => {
  const personaReplies = actionWording();
  const f = await actionFixture(['buttons', 'pin', 'edit'], {
    personaReplies,
    vkAdmins: [42],
    greetings: { members: [41, 42] },
  });
  try {
    const { observation } = await request(f);
    f.answers.push(observation);
    personaReplies.mockImplementationOnce(async (input) => ({
      origin: 'technical',
      chatId: input.chatId,
      version: null,
      current: () => true,
      text: 'Модель недоступна.',
    }));
    await f.choose(choice(f, 42));
    await f.choose(choice(f, 42));
    expect(f.requests.map((r) => r.kind)).toEqual(['inspect', 'publish', 'inspect', 'pin']);
    expect(f.db.prepare('SELECT state FROM pin_requests').pluck().get()).toBe('confirmed');
    expect(
      f.db.prepare("SELECT text FROM messages WHERE platform_message_id='901'").pluck().get(),
    ).toBe(f.requests[1]?.text);
  } finally {
    await f.close();
  }
});

test.each([42, 73, 44])(
  'нужно ровно одно отдельное подтверждение. Администратор %s',
  async (user) => {
    const f = await actionFixture(['buttons', 'pin', 'edit'], {
      vkAdmins: [42],
      greetings: { members: [41, 42, 44, 73] },
    });
    try {
      if (user === 44)
        f.db
          .prepare("INSERT INTO bot_admin_grants VALUES(?,?,'explicit',?,NULL)")
          .run(f.scope.chatId, 'vk:44', f.start);
      const { source, old, observation } = await request(
        f,
        'pin',
        user === 73 ? 73 : 41,
        user === 73 ? 'Помести это сообщение в закреп' : undefined,
      );
      await f.choose(choice(f, 41));
      await f.choose({ ...choice(f, user), purpose: 'poll' });
      await f.choose({ ...choice(f, user), generation: f.scope.generation + 1 });
      await f.choose({ ...choice(f, user), version: 2 });
      expect(f.requests).toHaveLength(2);
      f.answers.push(observation);
      await f.choose(choice(f, user));
      await f.choose(choice(f, 73));
      expect(f.requests.filter((r) => r.kind === 'pin')).toMatchObject([
        {
          target: String(source),
          targetHash: messageHash(text),
          previous: String(old),
          previousHash: messageHash(previous),
          userId: 'vk:' + user,
        },
      ]);
      expect(f.db.prepare('SELECT state FROM pin_requests').pluck().get()).toBe('confirmed');
      expect(f.requests.at(-1)?.text).toBe('Сообщение закреплено.');
    } finally {
      await f.close();
    }
  },
);
test.each([
  'смена закрепа',
  'изменение цели',
  'удаление цели',
  'истечение',
  'отказ',
  'нет права',
  'пауза',
])('временное согласие отозвано — %s', async (scenario) => {
  const f = await actionFixture(['buttons', 'pin', 'edit']);
  try {
    const { source, observation } = await request(f);
    if (scenario === 'истечение') f.db.prepare('UPDATE pin_requests SET expires_at=0').run();
    if (scenario === 'изменение цели')
      f.db
        .prepare("UPDATE messages SET text='изменение' WHERE platform_message_id=?")
        .run(String(source));
    if (scenario === 'удаление цели')
      f.db.prepare('DELETE FROM messages WHERE platform_message_id=?').run(String(source));
    if (scenario === 'пауза')
      f.db.prepare('UPDATE chats SET enabled=0 WHERE chat_id=?').run(f.scope.chatId);
    f.answers.push({
      ...observation,
      ...(scenario === 'нет права' && { canPin: false }),
      ...(scenario === 'смена закрепа' && { pinned: '1000' }),
    });
    await f.choose(choice(f, 73, scenario === 'отказ' ? 2 : 1));
    expect(f.requests.some((r) => r.kind === 'pin')).toBe(false);
  } finally {
    await f.close();
  }
});
test('открепление только конкретной цели и только отдельным ответом администратора', async () => {
  const f = await actionFixture(['pin', 'edit']);
  try {
    const { observation, source } = await request(f, 'unpin');
    const target = f.message(
      f.submit(f.requests[1]!.text!, -group, undefined, undefined, false, 901),
    );
    await f.journaled(f.submit('Подтверждаю', 41, target));
    await f.journaled(f.submit('Да', 73, target));
    expect(f.requests).toHaveLength(2);
    f.answers.push(observation, { status: 'rejected' });
    await f.journaled(f.submit('Подтверждаю', 73, target));
    await until(() =>
      expect(f.requests.filter((r) => r.kind === 'unpin')).toMatchObject([
        { target: String(source), previous: String(source) },
      ]),
    );
    expect(f.db.prepare('SELECT state FROM pin_requests').pluck().get()).toBe('rejected');
    expect(f.requests.at(-1)?.text).toContain('не удалось');
    expect(f.complete).toHaveBeenCalledTimes(1);
  } finally {
    await f.close();
  }
});

test('чтение текущего закрепа не создаёт запроса администраторам', async () => {
  const f = await actionFixture(['pin', 'buttons', 'edit']);
  try {
    const source = f.submit(text, 42);
    await f.journaled(source);
    f.answers.push({ ...status, pinned: String(source), previousHash: messageHash(text) });
    f.complete.mockResolvedValueOnce(toolCall('read_pin')).mockResolvedValueOnce(answer);
    await f.trace(f.submit(mention + ' Кто это закрепил?', 41, f.message(source)));
    expect(f.requests.map((r) => r.kind)).toEqual(['inspect']);
    expect(f.db.prepare('SELECT count(*) FROM pin_requests').pluck().get()).toBe(0);
    expect(f.sends).toHaveLength(1);
  } finally {
    await f.close();
  }
});
