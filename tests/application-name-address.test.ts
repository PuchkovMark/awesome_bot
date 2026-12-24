import { expect, test } from 'vitest';
import { answer, chat, fixture, group, peer, until } from './helpers/application-response-fixture';

test('вопросы по имени получают по одному reply после повтора каждого события VK', async () => {
  const app = await fixture();
  const questions = [
    { text: 'Пенёк, где встречаемся завтра?' },
    { text: 'Где встречаемся завтра, Пенек?' },
    { text: 'Где, Пенёк, встречаемся завтра?' },
    { text: 'пенек где встречаемся завтра' },
    { text: 'Пенёк, во сколько выходим?' },
    { text: 'Когда, Пенёк, выходим?', forwarded: true },
  ];
  try {
    for (const [index, { text, forwarded }] of questions.entries()) {
      const id = app.submit(text, 41, undefined, peer, forwarded);
      await app.published(id);
      const trace = await app.trace(id);
      expect(trace.payload).toMatchObject({
        route: { kind: 'name', mode: 'normal' },
        model: { invoked: 'yes' },
        publication: { status: 'delivered' },
      });
      const replies = () =>
        app.sends.filter((message) => message.reply_message?.conversation_message_id === id);
      expect(replies()).toEqual([
        expect.objectContaining({
          peer_id: peer,
          text: answer.text,
          reply_message: expect.objectContaining({
            peer_id: peer,
            conversation_message_id: id,
            from_id: 41,
          }),
        }),
      ]);
      expect(app.callsWithoutProfileUpdates()).toHaveLength(index + 1);

      app.replay(id);
      await app.journaled(app.submit('Отмечу это в расписании.'));
      const inputs = (await app.storage.messages.list(app.scope, { limit: 100 })).filter(
        (row) => row.messageId === String(id),
      );
      expect(inputs).toEqual([
        expect.objectContaining({ chatId: chat, role: 'user', userId: 'vk:41', text }),
      ]);
      expect(replies()).toHaveLength(1);
      expect(app.callsWithoutProfileUpdates()).toHaveLength(index + 1);
    }
    expect(app.sends).toHaveLength(questions.length);
  } finally {
    await app.close();
  }
});

test('в нормальной беседе обсуждение, цитата и чужой reply остаются только в журнале', async () => {
  const app = await fixture();
  try {
    const parentText = 'Посмотрю расписание.';
    const parentId = app.submit(parentText, 42);
    await app.journaled(parentId);
    const question = 'Пенёк, где встречаемся завтра?';
    const ordinaryInputs = [
      'В лесу у тропинки стоит пенёк',
      'Где Пенёк?',
      'Куда ушёл Пенёк?',
      'Почему Пенёк молчит?',
      'Где встречаемся? Пенёк приедет вечером.',
      `Ира спросила «${question}»`,
    ].map((text) => ({ id: app.submit(text), text }));
    const otherReplyId = app.submit(question, 41, {
      peer_id: peer,
      conversation_message_id: parentId,
      from_id: 42,
      date: Math.floor(app.start / 1000),
      text: parentText,
    });
    await app.journaled(app.submit('Отмечу это в расписании.'));

    const history = await app.storage.messages.list(app.scope, { limit: 100 });
    for (const { id, text } of ordinaryInputs)
      expect(history.filter((row) => row.messageId === String(id))).toEqual([
        expect.objectContaining({ chatId: chat, role: 'user', userId: 'vk:41', text }),
      ]);
    expect(history.filter((row) => row.messageId === String(otherReplyId))).toEqual([
      expect.objectContaining({
        chatId: chat,
        role: 'user',
        userId: 'vk:41',
        text: question,
        replyToMessageId: String(parentId),
      }),
    ]);
    expect(app.complete).not.toHaveBeenCalled();
    expect(app.sends).toEqual([]);
    expect(await app.storage.traces.last(app.scope)).toBeNull();

    const mentionId = app.submit(`[club${group}|Пенёк] Где встречаемся завтра?`);
    expect((await app.trace(mentionId)).payload.route?.kind).toBe('mention');
    expect(app.sends[0]?.reply_message?.conversation_message_id).toBe(mentionId);
    const botReplyId = app.submit('Во сколько выходим?', 41, app.sends[0]!);
    expect((await app.trace(botReplyId)).payload.route?.kind).toBe('reply');
    expect(app.sends[1]?.reply_message?.conversation_message_id).toBe(botReplyId);
    expect(app.complete).toHaveBeenCalledTimes(2);
  } finally {
    await app.close();
  }
});

test.each([16000, 128000])(
  'в беседе своё имя сохраняется при смене персонажа, окно %i',
  async (modelContextTokens) => {
    const app = await fixture({
      modelContextTokens,
      systemPrompt: 'Отвечай кратко.',
      groupReplyClient: {
        async complete(request) {
          return {
            ...answer,
            text: request.messages[0]!.text!.includes('Аня написала') ? 'промолчать' : 'ответить',
          };
        },
      },
    });
    try {
      await app.storage.authorization.transaction(app.scope, (tx) =>
        tx.grant({ userId: 'vk:41', basis: 'explicit', grantedAt: app.start, grantedBy: 'vk:73' }),
      );
      for (const [text, name, reply] of [
        ['пенек, ты тут?', 'Макс', 'Я тут.'],
        ['Пенёк — это ты?', 'Алекс', 'Да, это я.'],
        ['Сколько будет два плюс два, ПЕНЕК?', 'Макс', 'Четыре.'],
        ['Пенёк, как убрать пенёк в саду?', 'Алекс', 'Обкопай пень и убери корни.'],
      ] as const) {
        if (app.sends.length) {
          app.submit('/персонаж ' + name);
          await until(() => expect(app.sends.at(-1)?.text).toContain('отвечает ' + name));
        }
        app.complete.mockResolvedValueOnce({ ...answer, text: reply });
        const id = app.submit(text);
        await app.published(id);
        const req = app.complete.mock.calls.at(-1)![0];
        expect(req.system.split('Ты — Пенёк')).toHaveLength(2);
        expect(JSON.parse(req.messages[0]!.text!).persona.name).toBe(name);
        expect(app.sends.at(-1)?.text).toBe(reply);
      }
      const count = app.sends.length;
      app.submit('Аня написала „Пенек, ты тут?“');
      await app.journaled(app.submit('Обсудим позже.'));
      expect(app.sends).toHaveLength(count);
      expect(app.complete).toHaveBeenCalledTimes(4);
    } finally {
      await app.close();
    }
  },
  15000,
);
