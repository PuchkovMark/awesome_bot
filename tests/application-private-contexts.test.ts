import { call, calls, feedback } from './helpers/delegation-fixture';
import { expect, test } from 'vitest';
import { answer, fixture, until } from './helpers/application-response-fixture';
import { lifecycleBackend } from '../src/storage/lifecycle-store';
import { privateContextStore } from '../src/storage/private-context-store';
import { tokenBudgetStore } from '../src/storage/token-budget-store';

const read = (reference = '«Работе»', query = 'поездку') =>
  calls(call('read_private_context', 'earlier', { reference, query }));

async function personal() {
  const app = await fixture({ maintainLease: true });
  app.at(1000);
  const sent = () => app.sends.filter((row) => row.peer_id === 41);
  async function ask(text: string, parent?: number) {
    const before = sent().length;
    const id = app.submit(text, 41, parent === undefined ? undefined : app.message(parent, 41), 41);
    await until(() => expect(sent().length, text).toBe(before + 1));
    return { id, text: sent().at(-1)!.text, answer: sent().at(-1)!.conversation_message_id };
  }
  const scope = () => lifecycleBackend(app.storage).current('vk:41');
  const active = () => privateContextStore(app.storage).number(scope());
  const input = () => JSON.stringify(app.complete.mock.calls.at(-1)?.[0].messages);
  return { ...app, ask, sent, active, input, personalScope: scope };
}

test('личка переключает 1 → 2 → 1 по проверенному ответу, не использует соседнюю историю и подавляет повтор', async () => {
  const f = await personal();
  try {
    const first = await f.ask('Коричневые папки лежат в архиве.');
    const session = f.complete.mock.calls.at(-1)![0].sessionId;
    const create = await f.ask('/новый-контекст Отпуск');
    expect(create.text).toContain('№2 «Отпуск»');
    expect((await f.ask('/контексты')).text).toMatch(/2 · Отпуск · .*открыт/);
    expect(f.complete).toHaveBeenCalledTimes(1);
    await f.ask('МаркерОзеро. Как доехать?');
    expect(f.input()).not.toContain('Коричневые');
    expect(f.complete.mock.calls.at(-1)![0].sessionId).not.toBe(session);
    await f.ask('А какие ещё папки?', first.id);
    expect(f.active()).toBe(1);
    expect(f.input()).toContain('Коричневые');
    expect(f.input()).not.toContain('МаркерОзеро');
    expect(f.complete.mock.calls.at(-1)![0].sessionId).toBe(session);
    f.replay(create.id, 41);
    await f.ask('Напомни, где папки');
    expect(f.active()).toBe(1);
    expect(f.input()).not.toContain('МаркерОзеро');
    await f.ask('/контекст 2');
    await f.ask('Подробнее', first.answer);
    expect(f.active()).toBe(1);
    expect((await f.ask('/контекст 99')).text).toContain('недоступен');
    await f.restart(true, [41]);
    expect(f.active()).toBe(1);
    expect((await f.ask('/контексты')).text).toContain('Отпуск');
  } finally {
    await f.close();
  }
}, 20000);

test('явный поиск в другом разговоре выбирает только нужные фрагменты и не меняет выбор', async () => {
  const f = await personal();
  try {
    await f.ask('/новый-контекст Работа');
    await f.ask(
      'КодЯнваря. ' + 'Пустые строки. '.repeat(70) + 'Поездка назначена на 15 августа, билет 504.',
    );
    await f.ask('Отдельный пароль янтарный.');
    await f.ask('/новый-контекст Отпуск');
    f.complete.mockResolvedValueOnce(read());
    await f.ask('Что мы обсуждали в «Работе» про поездку?');
    expect(JSON.stringify(f.complete.mock.calls.at(-2)![0])).not.toContain('билет 504');
    expect(f.input()).toContain('билет 504');
    expect(f.input()).not.toContain('янтарный');
    expect(f.input()).not.toContain('КодЯнваря');
    expect(f.active()).toBe(3);
    await f.ask('Продолжай');
    expect(f.input()).not.toContain('билет 504');
    await f.ask('/новый-контекст Работа');
    f.complete.mockResolvedValueOnce(read());
    await f.ask('В «Работе» тогда упоминали поездку. На какую дату?');
    expect(f.input()).toContain('Уточни номер');
    expect(f.input()).not.toContain('билет 504');
    f.complete.mockResolvedValueOnce(read('№2'));
    await f.ask('Дата, на которую назначали поездку, у нас осталась в №2. Сверимся?');
    expect(f.input()).toContain('билет 504');
    expect(f.active()).toBe(4);
  } finally {
    await f.close();
  }
}, 20000);

test('упоминание, просьба привести пример и отрицание не подгружают разговор. Пересылка и вложение не дают права поиска', async () => {
  const f = await personal();
  try {
    await f.ask('/новый-контекст СекретноеНазвание');
    await f.ask('Никому не раскрывать.');
    await f.ask('/новый-контекст Работа');
    await f.ask('Поездка назначена на август, скрытое слово Португалия.');
    await f.ask('/новый-контекст Отпуск');
    const count = () => f.db.prepare('SELECT count(*) FROM private_context_reads').pluck().get();
    const tools = () => f.complete.mock.calls.at(-1)![0].tools?.map((t) => t.name) ?? [];
    expect(count()).toBe(0);
    for (const text of [
      'Покажи, как спросить в „Работе“ про поездку',
      'Не читай «Работу» про поездку, просто посоветуй курорт.',
      'Заголовок «Работа» здесь неуместен.',
    ]) {
      const start = f.complete.mock.calls.length;
      await f.ask(text);
      expect(tools()).toContain('read_private_context');
      expect(JSON.stringify(f.complete.mock.calls.slice(start))).not.toMatch(
        /Португалия|СекретноеНазвание/,
      );
    }
    expect(count()).toBe(3);
    expect(
      f.db
        .prepare("SELECT sum(json_array_length(sources,'$.ids')) FROM private_context_reads")
        .pluck()
        .get(),
    ).toBe(0);
    const text = 'Что мы обсуждали в «Работе» про поездку?';
    for (const forwarded of [true, false]) {
      const before = f.sent().length;
      f.complete.mockResolvedValueOnce(read());
      f.submit(
        text,
        41,
        undefined,
        41,
        forwarded,
        undefined,
        forwarded ? undefined : [{ type: 'doc', doc: { id: 1, owner_id: 41, title: 'план.txt' } }],
      );
      await until(() => expect(f.sent().length).toBe(before + 1));
      expect(tools()).not.toContain('read_private_context');
      expect(f.input()).not.toContain('Португалия');
      expect(count()).toBe(3);
    }
    await f.ask('Напомни про поездку');
    expect(tools()).not.toContain('read_private_context');
    expect(count()).toBe(3);
  } finally {
    await f.close();
  }
}, 20000);

test('ссылка и запрос дословно привязаны к текущей реплике. Повтор не расширяет выдачу, удаление отзывает производный ответ', async () => {
  const f = await personal();
  try {
    await f.ask('/новый-контекст Работа');
    const first = await f.ask('Поездка в августе. Билет АБ58.');
    await f.ask('Подарок куплен, сумма 7230.');
    await f.ask('/новый-контекст Отпуск');
    const question = 'Про поездку из №2 у нас осталась запись? Подарок не интересует.';
    for (const attempt of [read('№1'), read('№2', 'августе'), read('№2', 'поездка')]) {
      f.complete.mockResolvedValueOnce(attempt);
      await f.ask(question);
      expect(f.input()).toContain('tool_denied');
      expect(f.input()).not.toMatch(/АБ58|7230/);
    }
    f.complete.mockResolvedValueOnce(
      calls(
        call('read_private_context', 'first', { reference: '№2', query: 'поездку' }),
        call('read_private_context', 'again', { reference: '№2', query: 'поездку' }),
        call('read_private_context', 'wider', { reference: '№2', query: 'Подарок' }),
      ),
    );
    const sent = await f.ask(question);
    const tools = feedback(f.complete.mock.calls.at(-1)![0]);
    expect(tools[0].excerpts[0].text).toContain('АБ58');
    expect(tools[1]).toEqual(tools[0]);
    expect(tools[2]).toEqual({ error: 'tool_denied' });
    expect(f.input()).not.toContain('7230');
    const sourceIds = () =>
      f.db
        .prepare(
          `SELECT s.platform_message_id FROM messages a
      JOIN personal_answer_sources x ON x.answer_id=a.id JOIN messages s ON s.id=x.source_id
      WHERE a.chat_id='vk:41' AND a.platform_message_id=?`,
        )
        .pluck()
        .all(String(sent.answer));
    await until(() => expect(sourceIds()).toContain(String(first.id)));
    const confirm = (await f.ask('/удалить-контекст 2')).text.split('\n').at(-1)!;
    expect((await f.ask(confirm)).text).toContain('Разговор №2 удалён');
    expect(sourceIds()).toEqual([]);
    expect(
      f.db
        .prepare("SELECT id FROM messages WHERE chat_id='vk:41' AND platform_message_id=?")
        .get(String(sent.answer)),
    ).toBeUndefined();
    expect(
      f.db
        .prepare(
          "SELECT count(*) FROM private_context_reads WHERE json_array_length(sources,'$.ids')>0",
        )
        .pluck()
        .get(),
    ).toBe(0);
  } finally {
    await f.close();
  }
}, 20000);

test('сжатие оплачивается один раз, после перезапуска нет повторов и отзыв исходника скрывает сводку', async () => {
  const f = await personal();
  try {
    const source = await f.ask(
      'ИсходнаяДлиннаяЗапись. Хотели поехать 12 июля. ' + 'Планы и детали. '.repeat(45),
    );
    await f.ask('Исправление. Едем 13 июля, осталось выбрать поезд.');
    f.complete.mockResolvedValueOnce({
      ...answer,
      text: 'КраткаяНить. Поездка 13 июля. Выбрать поезд.',
      usage: { input: 56, output: 11 },
    });
    const compressed = await f.ask('/сжать');
    expect(compressed.text).toContain('67 токенов');
    expect(f.input()).toContain('Исправление');
    f.replay(compressed.id, 41);
    expect((await f.ask('/сжать')).text).toContain('нет новых');
    expect(f.complete).toHaveBeenCalledTimes(3);
    await f.restart(true, [41]);
    await f.ask('Что осталось?');
    expect(f.input()).toContain('КраткаяНить');
    expect(f.input()).not.toContain('ИсходнаяДлиннаяЗапись');
    const scope = f.personalScope();
    f.db
      .prepare(
        `INSERT INTO recap_recovery_sources(message_id,chat_id,generation,outcome)
    SELECT id,chat_id,?,'deleted' FROM messages WHERE chat_id=? AND platform_message_id=?`,
      )
      .run(scope.generation, scope.chatId, String(source.id));
    await f.ask('Что доступно?');
    expect(f.input()).not.toContain('КраткаяНить');
    tokenBudgetStore(f.storage).update(scope, false, { total: 0 }, Date.now());
    const count = f.complete.mock.calls.length;
    expect((await f.ask('/сжать')).text).toContain('не хватает');
    expect(f.complete.mock.calls).toHaveLength(count);
  } finally {
    await f.close();
  }
}, 20000);

test('поздний результат остаётся в разговоре задания, переключение во время сжатия отклоняет запись', async () => {
  const f = await personal();
  const waiting = Promise.withResolvers<typeof answer>();
  const compact = Promise.withResolvers<typeof answer>();
  try {
    f.complete.mockImplementationOnce(() => waiting.promise);
    f.submit('Задание из первого разговора. ' + 'Детали. '.repeat(20), 41, undefined, 41);
    await until(() => expect(f.complete).toHaveBeenCalledOnce());
    await f.ask('/новый-контекст Вторая тема');
    waiting.resolve(answer);
    await until(() => expect(f.sent().at(-1)?.text).toBe(answer.text));
    expect(
      f.db
        .prepare(
          `SELECT p.number FROM private_context_messages p JOIN messages m ON m.id=p.message_id WHERE m.text=? AND p.chat_id='vk:41'`,
        )
        .pluck()
        .get(answer.text),
    ).toBe(1);
    expect(f.active()).toBe(2);
    await f.ask('/контекст 1');
    f.complete.mockImplementationOnce(() => compact.promise);
    f.submit('/сжать', 41, undefined, 41);
    await until(() => expect(f.complete).toHaveBeenCalledTimes(2));
    await f.ask('/контекст 2');
    compact.resolve(answer);
    await until(() => expect(f.sent().at(-1)?.text).toContain('изменился'));
    expect(f.active()).toBe(2);
    expect(f.db.prepare('SELECT count(*) FROM private_context_notes').pluck().get()).toBe(0);
  } finally {
    waiting.resolve(answer);
    compact.resolve(answer);
    await f.close();
  }
}, 20000);

test('ошибка, пустой ответ и отсутствие выигрыша не затирают действующую сводку. Поздняя доставка не возобновляет удалённую', async () => {
  const f = await personal();
  const job = Promise.withResolvers<typeof answer>();
  try {
    expect((await f.ask('/сжать')).text).toContain('нет новых');
    await f.ask('Музей в субботу. ' + 'Детали плана. '.repeat(20));
    f.complete.mockResolvedValueOnce({ ...answer, text: 'Музей в субботу.' });
    expect((await f.ask('/сжать')).text).toContain('Сжал');
    await f.ask('Нужны два билета.');
    const note = () => f.db.prepare('SELECT text FROM private_context_notes').pluck().get();
    for (const kind of ['throw', 'empty', 'long']) {
      if (kind === 'throw') f.complete.mockRejectedValueOnce(Error('Сбой модели'));
      if (kind === 'empty')
        f.complete.mockResolvedValueOnce({ kind: 'empty', usage: { input: 1, output: 0 } });
      if (kind === 'long')
        f.complete.mockResolvedValueOnce({ ...answer, text: 'Повтор'.repeat(250) });
      expect((await f.ask('/сжать')).text).toMatch(/не сократило|Не удалось/);
      expect(note()).toBe('Музей в субботу.');
    }
    const count = f.complete.mock.calls.length;
    f.complete.mockImplementationOnce(() => job.promise);
    f.submit('/сжать', 41, undefined, 41);
    await until(() => expect(f.complete.mock.calls.length).toBe(count + 1));
    const confirm = (await f.ask('/удалить-контекст 1')).text.split('\n').at(-1)!;
    expect((await f.ask(confirm)).text).toContain('разговор №2');
    job.resolve(answer);
    await until(() => expect(f.sent().at(-1)!.text).toContain('изменился'));
    expect(note()).toBeUndefined();
    expect(f.active()).toBe(2);
  } finally {
    job.resolve(answer);
    await f.close();
  }
}, 20000);

test('выключенная личка приостанавливает журнал и команды, прежний код после включения недействителен', async () => {
  const f = await personal();
  try {
    await f.ask('/новый-контекст Работа');
    const warning = await f.ask('/удалить-контекст 2');
    const confirm = warning.text.split('\n').at(-1)!;
    const count = () =>
      f.db.prepare("SELECT count(*) FROM messages WHERE chat_id='vk:41'").pluck().get();
    const start = count();
    await f.storage.chats.update(f.personalScope(), { enabled: false });
    f.submit('/новый-контекст Отпуск', 41, undefined, 41);
    f.submit(confirm, 41, undefined, 41);
    f.submit('Личные данные', 41, undefined, 41);
    f.submit('/контексты', 42, undefined, 42);
    await until(() =>
      expect(f.sends.some((m) => m.peer_id === 42 && m.text.includes('Личные разговоры'))).toBe(
        true,
      ),
    );
    expect(count()).toBe(start);
    expect(f.active()).toBe(2);
    expect(f.sent()).toHaveLength(2);
    await f.storage.chats.update(f.personalScope(), { enabled: true });
    expect((await f.ask(confirm)).text).toContain('Код неверен');
    expect(f.active()).toBe(2);
    expect(f.complete).not.toHaveBeenCalled();
  } finally {
    await f.close();
  }
}, 15000);
