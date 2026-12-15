import { expect, test } from 'vitest';
import { stationDiscussion as station } from '../src/evals/discussion-threads';
import { estimateRequestInput } from '../src/core/context/budget';
import { answer, fixture, mention, until } from './helpers/application-response-fixture';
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
const address = '[club314|Пенёк], ';
const negative = 'Не удаляй тему про встречу. Где мы остановились?';
test.each([negative, 'удаляй тему'])(
  'ошибочный forget с цитатой «%s» не меняет тему и её источники',
  async (quote) => {
    const f = await fixture({ modelContextTokens: 32000 });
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

test('прямые реплики переживают перезапуск и переключение темы; запрос зрителя сохраняет положение', async () => {
  const f = await fixture({ threshold: 20, limit: 20, modelContextTokens: 32000 });
  try {
    f.complete.mockResolvedValueOnce(turn(start));
    const id = f.submit(mention + ' Сыграем в карты? Девятка на столе.');
    expect((await f.trace(id)).payload.publication.status).toBe('delivered');
    expect(f.sends.at(-1)?.text).toBe('Играем.');
    expect(f.complete).toHaveBeenCalledOnce();
    const anchor = f.sends.at(-1)!;
    expect(f.db.prepare('SELECT key FROM topic_facts ORDER BY key').pluck().all()).toEqual([
      '@title',
      'валет',
      'девятка',
    ]);
    f.complete.mockResolvedValueOnce(answer);
    const other = f.submit(mention + ' Во сколько встреча?', 92);
    await f.trace(other);
    const data = JSON.parse(f.complete.mock.calls.at(-1)![0].messages[0]!.text!);
    expect(data.conversationTopics).toEqual([{ topic: 1, revision: 2, title: 'Карты' }]);
    await f.restart(true);
    const parent = { ...anchor, from_id: 41, conversation_message_id: id };
    const silent = f.submit('Девятка ушла в отбой.', 41, parent);
    await f.journaled(silent);
    const silentParent = {
      ...parent,
      conversation_message_id: silent,
      text: 'Девятка ушла в отбой.',
    };
    f.complete.mockResolvedValueOnce({ ...answer, text: 'Эта карта в отбое.' });
    const last = f.submit(mention + ' Чем ты побил девятку?', 92, silentParent);
    await f.trace(last);
    const req = f.complete.mock.calls.at(-1)![0];
    expect(JSON.parse(req.messages[0]!.text!).conversationTopics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ text: 'Девятка ушла в отбой.' }),
        expect.objectContaining({ key: 'валет', value: 'в отбое' }),
      ]),
    );
    expect(estimateRequestInput(req) + req.maxOutputTokens).toBeLessThanOrEqual(32000);
    expect(f.db.prepare('SELECT revision FROM conversation_topics').pluck().get()).toBe(2);
  } finally {
    await f.close();
  }
});
test('потеря квитанции сохраняет входящий факт, собственный ход остаётся неподтверждённым', async () => {
  const f = await fixture({ modelContextTokens: 32000 });
  try {
    f.failSend((text) => (text === start.answer ? 'unknown' : undefined));
    f.complete.mockResolvedValueOnce(turn(start));
    const trace = await f.trace(f.submit(mention + ' Сыграем?'));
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
  const f = await fixture({ modelContextTokens: 32000 });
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

test('неопределённая просьба, пересылка и чужой адресат не разрешают забыть «Карты»', async () => {
  const f = await fixture({ threshold: 20, limit: 20, modelContextTokens: 32000 });
  try {
    f.complete.mockResolvedValueOnce(turn(start));
    await f.trace(f.submit(address + 'Играем.'));
    for (const [text, forward] of [
      ['Забудь партию.', false],
      ['Забудь тему «Карты».', false],
      ['Забудь тему «Карты».', '/забудь тему «Карты».'],
      ['[id88|Оля], забудь тему «Карты».', false],
      ['Если удалишь тему «Карты», сообщи.', false],
      ['«Забудь тему Карты»', false],
      ['Можешь удалить тему Карты?', false],
      ['Да', false],
    ] as const) {
      f.complete.mockResolvedValueOnce(
        turn({ action: 'forget', topic: 1, revision: 2, quote: text, answer: 'Забыл эту тему.' }),
      );
      const id = f.submit(address + text, 41, undefined, undefined, forward);
      expect((await f.trace(id)).payload.publication.status).toBe('delivered');
      expect(f.sends.at(-1)?.text).not.toContain('Забыл');
      expect(f.db.prepare('SELECT revision FROM conversation_topics').pluck().get()).toBe(2);
    }
  } finally {
    await f.close();
  }
}, 15_000);

test.each(['участник', 'администратор'])(
  'удаление общей темы после подтверждения командой — %s',
  async (who) => {
    const f = await fixture({ threshold: 20, limit: 20, modelContextTokens: 32000 });
    try {
      f.complete.mockResolvedValueOnce(turn(start));
      await f.trace(f.submit(mention + ' Играем.'));
      const act = async (actor: number, action: string, revision: number) => {
        f.complete.mockResolvedValueOnce(
          turn({
            topic: 1,
            revision,
            action,
            ...(action === 'forget' && { quote: '/забудь тему «Карты»' }),
            answer: 'Принято.',
          }),
        );
        const trace = await f.trace(
          f.submit(
            address + (action === 'forget' ? '/забудь тему «Карты».' : 'Я присоединяюсь к партии.'),
            actor,
          ),
        );
        expect(trace.payload.publication.status).toBe('delivered');
        return f.sends.at(-1)!.text;
      };
      expect(await act(98, 'forget', 2)).toContain('участник');
      expect(await act(98, 'forget', 2)).toContain('участник');
      expect(await act(42, 'update', 2)).toBe('Принято.');
      if (who === 'администратор')
        await f.storage.authorization.transaction(f.scope, (tx) =>
          tx.grant({ userId: 'vk:89', basis: 'explicit', grantedAt: f.start, grantedBy: 'vk:73' }),
        );
      expect(await act(who === 'администратор' ? 89 : 42, 'forget', 3)).toBe('Забыл эту тему.');
      expect(f.db.prepare('SELECT count(*) FROM topic_facts').pluck().get()).toBe(0);
    } finally {
      await f.close();
    }
  },
  12_000,
);

test('после отзыва источника во время ожидания публикации ответ с памятью подавляется', async () => {
  const f = await fixture({ hold: true, modelContextTokens: 32000 });
  try {
    f.complete.mockResolvedValueOnce(turn(start));
    const id = f.submit(mention + ' Начнём партию.');
    await until(() => expect(f.holds).toHaveLength(1));
    f.holds[0]!.release();
    await f.trace(id);
    f.complete.mockResolvedValueOnce({ ...answer, text: 'Валет в отбое.' });
    const next = f.submit(mention + ' Где валет?', 41, f.sends.at(-1));
    await until(() => expect(f.holds).toHaveLength(2));
    f.db
      .prepare("UPDATE messages SET text='исправлено' WHERE platform_message_id=? AND chat_id=?")
      .run(String(id), f.scope.chatId);
    f.holds[1]!.release();
    expect((await f.trace(next)).payload.publication.status).toBe('suppressed');
    expect(f.sends.map((r) => r.text)).not.toContain('Валет в отбое.');
  } finally {
    await f.close();
  }
});

test('ошибочный выбор соседней темы и два одинаковых названия требуют уточнения', async () => {
  const f = await fixture({ threshold: 20, limit: 20, modelContextTokens: 32000 });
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

test('роль администратора проверяется заново после ответа модели', async () => {
  const f = await fixture({ modelContextTokens: 32000 });
  try {
    f.complete.mockResolvedValueOnce(turn(start));
    await f.trace(f.submit(address + 'Играем.'));
    await f.storage.authorization.transaction(f.scope, (tx) =>
      tx.grant({ userId: 'vk:89', basis: 'explicit', grantedAt: f.start, grantedBy: 'vk:73' }),
    );
    const quote = '/забудь тему «Карты»';
    f.complete.mockImplementationOnce(async () => {
      await f.storage.authorization.transaction(f.scope, (tx) => tx.remove('vk:89', false));
      return turn({ action: 'forget', topic: 1, revision: 2, quote, answer: 'Забыл эту тему.' });
    });
    const id = f.submit(address + quote, 89);
    // Отзыв прав меняет ревизию подключения и делает исходный ответ неактуальным.
    expect((await f.trace(id)).payload.publication.status).not.toBe('delivered');
    expect(await f.storage.authorization.transaction(f.scope, (tx) => tx.bases('vk:89'))).toEqual(
      [],
    );
    f.complete.mockResolvedValueOnce(
      turn({ action: 'forget', topic: 1, revision: 2, quote, answer: 'Забыл эту тему.' }),
    );
    expect((await f.trace(f.submit(address + quote, 89))).payload.publication.status).toBe(
      'delivered',
    );
    expect(f.sends.at(-1)?.text).toContain('участник');
    expect(f.db.prepare('SELECT revision FROM conversation_topics').pluck().get()).toBe(2);
    expect(f.sends.map((m) => m.text)).not.toContain('Забыл эту тему.');
  } finally {
    await f.close();
  }
}, 12_000);

test('отрицание не мешает ответить по делу и не позволяет заменить forget изменением фактов', async () => {
  const f = await fixture({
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
  const f = await fixture({ threshold: 20, limit: 20, modelContextTokens: 32000 });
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
    const f = await fixture({ threshold: 20, limit: 20, modelContextTokens: 32000, toolMode });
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
          .all(f.scope.chatId, 'user', String(first), String(id)),
      ).toEqual(['Играем.', quote]);
      expect(
        f.db
          .prepare('SELECT count(*) FROM messages WHERE chat_id=? AND role=? AND text=?')
          .pluck()
          .get(f.scope.chatId, 'assistant', 'Забыл эту тему.'),
      ).toBe(failed ? 0 : 1);
    } finally {
      await f.close();
    }
  },
  20_000,
);

test('гонка во время выбора действия сохраняет новую версию и не публикует старый ответ', async () => {
  const f = await fixture({ modelContextTokens: 32000 });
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
  const f = await fixture({ modelContextTokens: 32000 });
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
    const f = await fixture({ modelContextTokens: 32000 });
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
      const id = f.submit(mention + ' Играем в слова. Моё слово — лавка.');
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
      await f.journaled(f.submit('Контрольное сообщение.', 73));
      expect(state()).toEqual(facts);
      expect(attempts).toBe(1);
    } finally {
      await f.close();
    }
  },
);

test.each([false, true])(
  'совместный проект получает источник из прочитанного родителя, другая тема %s',
  async (other) => {
    const f = await fixture({ modelContextTokens: 32768 });
    try {
      if (other) {
        f.complete.mockResolvedValueOnce(turn(start));
        await f.trace(f.submit(address + 'Давай играть в карты.'));
      }
      const source = f.submit(station.place, 42);
      await f.journaled(source);
      const child = f.submit('В той точке есть облака.', 42, f.message(source));
      await f.journaled(child);
      f.complete.mockResolvedValueOnce({
        kind: 'tool_calls',
        text: null,
        usage: answer.usage,
        calls: [
          {
            id: 'read',
            name: 'run_code',
            arguments: JSON.stringify({
              code: 'const r=await callTool("history_search",{query:"точке"});return await callTool("history_read",{ref:r.messages[0].ref,parents:1});',
            }),
          },
        ],
      });
      f.complete.mockImplementationOnce(async (req) => {
        const read = req.messages.findLast((m) => m.role === 'tool');
        const info = JSON.parse(read!.text!);
        const place = info.messages.find((m: { text: string }) => m.text === station.place);
        expect(info.messages[0].replyTo).toBe(place.ref);
        return turn({
          ...(other && { action: 'create' }),
          title: 'Станция',
          answer: station.constraint,
          changes: [
            { key: 'проект', value: 'плавучая станция', refs: ['current'] },
            { key: 'место', value: '55 км', refs: [place.ref] },
            { key: 'защита', value: 'от кислоты', speaker: 'bot' },
          ],
        });
      });
      const q = f.submit(address + station.idea, 41, f.message(child));
      await f.trace(q, 10000);
      expect(f.sends.at(-1)?.text).toBe(station.constraint);
      const evidence = f.db
        .prepare(
          `SELECT f.key,m.text FROM topic_facts f JOIN topic_fact_sources s ON s.fact_id=f.id JOIN messages m ON m.id=s.message_id`,
        )
        .all();
      expect(evidence).toEqual(
        expect.arrayContaining([
          { key: 'место', text: station.place },
          { key: 'защита', text: station.constraint },
          { key: 'проект', text: station.idea },
        ]),
      );
    } finally {
      await f.close();
    }
  },
);
