import { expect, test } from 'vitest';
import { actionFixture, toolCall } from './helpers/application-chat-actions';
import { answer, group } from './helpers/application-response-fixture';

const thanks = '[club314|Пенёк] Спасибо!';
const mark = toolCall('react_to_message', { label: 'Спасибо' });

test.each([false, true])('доступная форма занимает ровно один ответ, active=%s', async (active) => {
  const f = await actionFixture(['reaction'], { active });
  try {
    let first = 0;
    f.complete.mockImplementationOnce(async () => {
      expect(
        f.db
          .prepare('SELECT COUNT(*) FROM messages WHERE platform_message_id=?')
          .pluck()
          .get(String(first)),
      ).toBe(1);
      return mark;
    });
    first = f.submit(thanks);
    f.replay(first);
    await f.trace(first);
    f.replay(first);
    await f.journaled(f.submit('Сообщение соседа', 42));
    expect(f.requests).toMatchObject([{ kind: 'react', reaction: 2, target: String(first) }]);
    expect(f.sends).toHaveLength(0);
    expect(f.db.prepare('SELECT operation,state FROM reply_actions').all()).toEqual([
      { operation: 'react', state: 'confirmed' },
    ]);
  } finally {
    await f.close();
  }
});

test.each(['фон', 'молчание', 'отключение', 'своё событие'])(
  'нет самостоятельной отправки — %s',
  async (scenario) => {
    const f = await actionFixture(['reaction', 'sticker']);
    try {
      if (scenario === 'молчание')
        f.db.prepare("UPDATE chats SET response_mode='silent' WHERE chat_id=?").run(f.scope.chatId);
      if (scenario === 'отключение')
        f.db.prepare('UPDATE chats SET enabled=0 WHERE chat_id=?').run(f.scope.chatId);
      f.complete.mockResolvedValueOnce(mark);
      const id = f.submit(
        scenario === 'фон' ? 'Спасибо!' : thanks,
        scenario === 'своё событие' ? -group : 41,
      );
      if (scenario === 'фон' || scenario === 'молчание') await f.journaled(id);
      await f.close();
      expect(f.complete).not.toHaveBeenCalled();
      expect(f.requests).toHaveLength(0);
      expect(f.sends).toHaveLength(0);
    } catch (e) {
      await f.close().catch(() => {});
      throw e;
    }
  },
);

test.each([
  'Спасибо, а во сколько начало?',
  'Спасибо, исправь объявление',
  'Спасибо! Тут ошибка',
  'Можно согласовать?',
])('на вопрос или поручение модель выбирает текст среди тех же форм — %s', async (text) => {
  const f = await actionFixture(['reaction', 'sticker']);
  try {
    f.complete.mockResolvedValueOnce(answer);
    const id = f.submit('[club314|Пенёк] ' + text);
    await f.trace(id);
    expect(f.requests).toHaveLength(0);
    expect(f.sends).toHaveLength(1);
    expect(f.complete.mock.calls[0]?.[0].tools?.map((t) => t.name)).toEqual(
      expect.arrayContaining(['react_to_message', 'reply_sticker']),
    );
  } finally {
    await f.close();
  }
});

test('одна цитата не даёт основания для действия даже при выданной схеме', async () => {
  const f = await actionFixture(['reaction', 'sticker']);
  try {
    f.complete.mockResolvedValueOnce(mark);
    await f.trace(f.submit('[club314|Пенёк] «Спасибо»'));
    expect(f.requests).toEqual([]);
  } finally {
    await f.close();
  }
});
