import { expect, test } from 'vitest';
import { answer, fixture, until } from './helpers/application-response-fixture';
const turn = (args: object) => ({
  kind: 'tool_calls' as const,
  text: null,
  calls: [{ name: 'respond_topic', id: 'turn', arguments: JSON.stringify(args) }],
  usage: answer.usage,
});
const start = {
  title: 'Карты',
  answer: 'Играем.',
  changes: [
    { key: 'девятка', before: '', value: 'на столе' },
    { key: 'валет', before: '', value: 'в отбое', speaker: 'bot' },
  ],
};

// Карточки остались только внутри выбранного личного разговора.
async function personal(options: Parameters<typeof fixture>[0]) {
  const app = await fixture({ ...options, maintainLease: true });
  return {
    ...app,
    submit(
      text: string,
      from = 41,
      parent?: Parameters<typeof app.submit>[2],
      destination = 41,
      forward = false as string | boolean,
    ) {
      return app.submit(text, from, parent, destination, forward);
    },
    trace: (id: number, timeout = 10000) => app.trace(id, timeout, 41),
    journaled: (id: number) =>
      until(() =>
        expect(
          app.db
            .prepare("SELECT 1 FROM messages WHERE chat_id='vk:41' AND platform_message_id=?")
            .get(String(id)),
        ).toBeDefined(),
      ),
  };
}
const address = '';
const negative = 'Не удаляй тему про встречу. Где мы остановились?';
test.each([negative, 'удаляй тему'])(
  'ошибочный forget с цитатой «%s» не меняет тему и её источники',
  async (quote) => {
    const f = await personal({ modelContextTokens: 32000 });
    try {
      f.complete.mockResolvedValueOnce(turn({ ...start, title: 'Встреча' }));
      await f.trace(f.submit(address + 'Встреча у ворот. Берём карты.'));
      const state = () => ({
        topics: f.db.prepare('SELECT * FROM conversation_topics').all(),
        facts: f.db.prepare('SELECT * FROM topic_facts ORDER BY id').all(),
        sources: f.db.prepare('SELECT * FROM topic_fact_sources ORDER BY fact_id,message_id').all(),
      });
      const before = state();
      expect(before.topics).toMatchObject([{ revision: 2 }]);
      f.complete.mockResolvedValueOnce(
        turn({ action: 'forget', topic: 1, revision: 2, quote, answer: 'Забыл эту тему.' }),
      );
      const id = f.submit(address + negative);
      expect((await f.trace(id)).payload.publication.status).toBe('delivered');
      expect(state()).toEqual(before);
      expect(f.sends.at(-1)?.text).not.toContain('Забыл');
      await f.journaled(id);
    } finally {
      await f.close();
    }
  },
);

test('потеря квитанции сохраняет входящий факт, собственный ход остаётся неподтверждённым', async () => {
  const f = await personal({ modelContextTokens: 32000 });
  try {
    f.failSend((text) => (text === start.answer ? 'unknown' : undefined));
    f.complete.mockResolvedValueOnce(turn(start));
    const trace = await f.trace(f.submit(' Сыграем?'));
    expect(trace.payload.publication.status).not.toBe('delivered');
    expect(f.db.prepare('SELECT key FROM topic_facts ORDER BY key').pluck().all()).toEqual([
      '@title',
      'девятка',
    ]);
  } finally {
    await f.close();
  }
});

test('пересланное подтверждение отклоняется до вызова модели', async () => {
  const f = await personal({ modelContextTokens: 32000 });
  try {
    f.complete.mockResolvedValueOnce(turn(start));
    await f.trace(f.submit(address + 'Играем.'));
    const calls = f.complete.mock.calls.length;
    f.submit(address + '/забудь тему «Карты»', 41, undefined, undefined, 'Чужие слова');
    await until(() => expect(f.sends.at(-1)?.text).toContain('без пересылки'));
    expect(f.complete).toHaveBeenCalledTimes(calls);
    expect(f.db.prepare('SELECT revision FROM conversation_topics').pluck().get()).toBe(2);
  } finally {
    await f.close();
  }
});

test('после отзыва источника во время ожидания публикации ответ с памятью подавляется', async () => {
  const f = await personal({ hold: true, modelContextTokens: 32000 });
  try {
    f.complete.mockResolvedValueOnce(turn(start));
    const id = f.submit(' Начнём партию.');
    await until(() => expect(f.holds).toHaveLength(1));
    f.holds[0]!.release();
    await f.trace(id);
    f.complete.mockResolvedValueOnce({ ...answer, text: 'Валет в отбое.' });
    const next = f.submit(' Где валет?', 41, f.sends.at(-1));
    await until(() => expect(f.holds).toHaveLength(2));
    f.db
      .prepare("UPDATE messages SET text='исправлено' WHERE platform_message_id=? AND chat_id=?")
      .run(String(id), 'vk:41');
    f.holds[1]!.release();
    expect((await f.trace(next)).payload.publication.status).toBe('suppressed');
    expect(f.sends.map((r) => r.text)).not.toContain('Валет в отбое.');
  } finally {
    await f.close();
  }
});

test('ошибочный выбор соседней темы и два одинаковых названия требуют уточнения', async () => {
  const f = await personal({ threshold: 20, limit: 20, modelContextTokens: 32000 });
  try {
    const open = async (title: string) => {
      f.complete.mockResolvedValueOnce(
        turn(title === 'Карты' ? start : { ...start, action: 'create', title }),
      );
      await f.trace(f.submit(address + 'Начнём обсуждать ' + title));
      expect(f.sends.at(-1)?.text).toBe(start.answer);
    };
    await open('Карты');
    await open('Сюрприз');
    for (const topic of [2, 1]) {
      if (topic === 1) await open('карты');
      const quote = '/забудь тему «Карты»';
      f.complete.mockResolvedValueOnce(
        turn({ action: 'forget', topic, revision: 2, quote, answer: 'Забыл эту тему.' }),
      );
      const id = f.submit(address + quote);
      expect((await f.trace(id)).payload.publication.status).toBe('delivered');
      expect(f.sends.at(-1)?.text).toContain('точное название');
      expect(f.sends.at(-1)?.text).not.toContain('Сюрприз');
      expect(
        f.db.prepare('SELECT revision FROM conversation_topics ORDER BY id').pluck().all(),
      ).toEqual(topic === 2 ? [2, 2] : [2, 2, 2]);
    }
  } finally {
    await f.close();
  }
}, 12_000);

test('отрицание не мешает ответить по делу и не позволяет заменить forget изменением фактов', async () => {
  const f = await personal({
    threshold: 20,
    limit: 20,
    modelContextTokens: 32000,
    toolMode: 'code',
  });
  try {
    f.complete.mockResolvedValueOnce(turn(start));
    await f.trace(f.submit(address + 'Играем.'));
    const anchor = f.sends.at(-1);
    const question = 'Не удаляй тему «Карты». Где мы остановились?';
    const state = () => ({
      topic: f.db.prepare('SELECT revision,closed FROM conversation_topics').get(),
      facts: f.db.prepare('SELECT * FROM topic_facts ORDER BY id').all(),
      sources: f.db.prepare('SELECT * FROM topic_fact_sources ORDER BY fact_id,message_id').all(),
    });
    const before = state();
    const reply = 'Девятка на столе, валет в отбое.';
    for (const action of ['answer', 'close', 'update', 'текст']) {
      f.complete.mockResolvedValueOnce(
        action === 'текст'
          ? { ...answer, text: 'Забыл эту тему.' }
          : turn({
              action,
              topic: 1,
              revision: 2,
              quote: 'удаляй тему',
              answer: action === 'answer' ? reply : 'Забыл эту тему.',
              summary: 'Игра окончена',
              changes: [{ key: 'девятка', before: 'на столе', value: 'в отбое' }],
            }),
      );
      const id = f.submit(address + question, 41, anchor);
      expect((await f.trace(id)).payload.publication.status).toBe('delivered');
      if (action === 'answer') expect(f.sends.at(-1)?.text).toBe(reply);
      else expect(f.sends.at(-1)?.text).toContain('не удалял');
      expect(state()).toEqual(before);
    }
  } finally {
    await f.close();
  }
}, 15_000);

test('без актуальной версии, цели или цитаты не публикуем успех модели', async () => {
  const f = await personal({ threshold: 20, limit: 20, modelContextTokens: 32000 });
  try {
    f.complete.mockResolvedValueOnce(turn(start));
    await f.trace(f.submit(address + 'Играем.'));
    const quote = '/забудь тему «Карты»';
    for (const [patch, reason] of [
      [{ revision: 1 }, 'изменилась'],
      [{ revision: undefined }, 'точное название'],
      [{ topic: 99 }, 'точное название'],
      [{ quote: 'чужая просьба' }, 'не удалял'],
      [{ action: 'answer' }, 'точное название'],
    ] as const) {
      f.complete.mockResolvedValueOnce(
        turn({
          action: 'forget',
          topic: 1,
          revision: 2,
          quote,
          answer: 'Забыл эту тему.',
          ...patch,
        }),
      );
      const id = f.submit(address + quote);
      expect((await f.trace(id)).payload.publication.status).toBe('delivered');
      expect(f.sends.at(-1)?.text).toContain(reason);
      expect(f.db.prepare('SELECT revision FROM conversation_topics').pluck().get()).toBe(2);
    }
  } finally {
    await f.close();
  }
}, 15_000);

test.each(['standard', 'code'] as const)(
  'после перезапуска одно удаление переживает повтор события и сбой отправки в режиме %s',
  async (toolMode) => {
    const f = await personal({ threshold: 20, limit: 20, modelContextTokens: 32000, toolMode });
    try {
      f.complete.mockResolvedValueOnce(turn(start));
      const first = f.submit(address + 'Играем.');
      await f.trace(first);
      await f.restart(true);
      const quote = '/забудь тему „Карты“';
      const failed = toolMode === 'code';
      if (failed) f.failSend((text) => (text === 'Забыл эту тему.' ? 'unknown' : undefined));
      f.complete.mockResolvedValueOnce(
        turn({ action: 'forget', topic: 1, revision: 2, quote, answer: 'Принято.' }),
      );
      const id = f.submit(address + quote);
      const trace = await f.trace(id);
      expect(trace.payload.publication.status === 'delivered').toBe(!failed);
      expect(f.db.prepare('SELECT count(*) FROM conversation_topics').pluck().get()).toBe(0);
      expect(f.sends.filter((m) => m.text === 'Забыл эту тему.')).toHaveLength(failed ? 0 : 1);
      f.failSend(undefined);
      await f.restart(true);
      f.complete.mockResolvedValueOnce(turn(start));
      await f.trace(f.submit(address + 'Начинаем новую партию.'));
      const calls = f.complete.mock.calls.length;
      f.replay(id);
      // Следующий настоящий запрос проходит через ту же очередь после дубликата.
      f.complete.mockResolvedValueOnce({ ...answer, text: 'Девятка на столе.' });
      await f.trace(f.submit(address + 'Где девятка?'));
      expect(f.complete.mock.calls).toHaveLength(calls + 1);
      expect(f.db.prepare('SELECT id,revision FROM conversation_topics').all()).toEqual([
        { id: 2, revision: 2 },
      ]);
      expect(
        f.db
          .prepare(
            'SELECT text FROM messages WHERE chat_id=? AND role=? AND platform_message_id IN (?,?) ORDER BY id',
          )
          .pluck()
          .all('vk:41', 'user', String(first), String(id)),
      ).toEqual(['Играем.', quote]);
      expect(
        f.db
          .prepare('SELECT count(*) FROM messages WHERE chat_id=? AND role=? AND text=?')
          .pluck()
          .get('vk:41', 'assistant', 'Забыл эту тему.'),
      ).toBe(failed ? 0 : 1);
    } finally {
      await f.close();
    }
  },
  20_000,
);

test('гонка во время выбора действия сохраняет новую версию и не публикует старый ответ', async () => {
  const f = await personal({ modelContextTokens: 32000 });
  try {
    f.complete.mockResolvedValueOnce(turn(start));
    await f.trace(f.submit(address + 'Играем.'));
    const quote = '/забудь тему «Карты»';
    f.complete.mockImplementationOnce(async () => {
      f.db.prepare('UPDATE conversation_topics SET revision=revision+1 WHERE id=1').run();
      return turn({ action: 'forget', topic: 1, revision: 2, quote, answer: 'Забыл эту тему.' });
    });
    const id = f.submit(address + quote);
    expect((await f.trace(id)).payload.publication.status).not.toBe('delivered');
    expect(f.db.prepare('SELECT revision FROM conversation_topics').pluck().get()).toBe(3);
    expect(f.db.prepare('SELECT count(*) FROM topic_facts').pluck().get()).toBe(3);
    expect(f.sends.map((m) => m.text)).not.toContain('Забыл эту тему.');
  } finally {
    await f.close();
  }
}, 12_000);

test('обычный заголовок «Забытый сад» сохраняется, отрицание без слова «тема» не даёт закрыть обсуждение', async () => {
  const f = await personal({ modelContextTokens: 32000 });
  try {
    f.complete.mockResolvedValueOnce(turn(start));
    await f.trace(f.submit(address + 'Играем.'));
    f.complete.mockResolvedValueOnce(
      turn({
        action: 'close',
        topic: 1,
        revision: 2,
        quote: 'удаляй',
        summary: 'Конец игры',
        answer: 'Обсуждение окончено.',
      }),
    );
    await f.trace(f.submit(address + 'Не удаляй «Карты». Где мы остановились?'));
    expect(f.db.prepare('SELECT closed,revision FROM conversation_topics').get()).toEqual({
      closed: 0,
      revision: 2,
    });
    f.complete.mockResolvedValueOnce(
      turn({
        action: 'create',
        title: 'Забытый сад',
        answer: 'Читаем.',
        changes: [{ key: 'глава', value: 'первая' }],
      }),
    );
    await f.trace(f.submit(address + 'Создай тему «Забытый сад». Читаем первую главу.'));
    expect(f.sends.at(-1)?.text).toBe('Читаем.');
    expect(
      f.db.prepare("SELECT value FROM topic_facts WHERE key='@title' ORDER BY id").pluck().all(),
    ).toEqual(['Карты', 'Забытый сад']);
  } finally {
    await f.close();
  }
}, 12_000);

test.each(['delivered', 'unknown', 'unknownAfterDelivery', 'rollback'] as const)(
  'Лавка и пруд, исход %s',
  async (mode) => {
    const lost = mode !== 'delivered';
    const f = await personal({ modelContextTokens: 32000 });
    const text = 'Лавка и пруд';
    let attempts = 0;
    try {
      if (mode === 'rollback')
        f.db.exec(
          "CREATE TRIGGER fail_topic BEFORE INSERT ON topic_facts WHEN NEW.key='пенёк' BEGIN SELECT RAISE(ABORT,'PRIVATE'); END;",
        );
      f.failSend((body) => {
        if (body === text) {
          attempts++;
          if (mode === 'unknown' || mode === 'unknownAfterDelivery') return mode;
        }
        return undefined;
      });
      f.complete.mockResolvedValueOnce(
        turn({
          title: 'Прогулка',
          answer: text,
          changes: [
            { key: 'человек', before: '', value: 'лавка' },
            { key: 'пенёк', before: '', value: 'пруд', speaker: 'bot' },
          ],
        }),
      );
      const id = f.submit(' Играем в слова. Моё слово — лавка.');
      const trace = await f.trace(id);
      if (mode === 'rollback') expect(trace.payload.publication.reason).toBe('journal_failed');
      expect(f.sends.filter((s) => s.text === text)).toHaveLength(mode === 'unknown' ? 0 : 1);
      expect(
        f.db
          .prepare("SELECT count(*) FROM messages WHERE role='assistant' AND text=?")
          .pluck()
          .get(text),
      ).toBe(lost ? 0 : 1);
      const state = () =>
        f.db.prepare("SELECT key FROM topic_facts WHERE key!='@title' ORDER BY key").pluck().all();
      expect(trace.payload.publication.status).toBe(lost ? 'unknown' : 'delivered');
      expect(state()).toEqual(lost ? ['человек'] : ['пенёк', 'человек']);
      const facts = state();
      await f.restart(true);
      f.replay(id);
      await f.trace(f.submit('Контрольное сообщение.'));
      expect(state()).toEqual(facts);
      expect(attempts).toBe(1);
    } finally {
      await f.close();
    }
  },
);
