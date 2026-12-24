import { expect, test, vi } from 'vitest';
import { answer, fixture, mention, peer, until } from './helpers/application-response-fixture';
import type { LlmResult } from '../src/llm/types';
const update = 'Уже перенесли на восемь, вопрос закрыт.';
const invitation = 'Кто завтра идёт на каток?';
const result = { ...answer, text: 'В семь.' };

test.each([
  [false, false],
  [false, true],
  [true, false],
  [true, true],
] as const)(
  'инициатива %s, поправка %s, вход модели остаётся прежним',
  async (active, changed) => {
    const f = await fixture({ active, threshold: 12, limit: 12 });
    const waiting = Promise.withResolvers<LlmResult>();
    try {
      await f.journaled(f.submit('Встречаемся в семь.', 43));
      if (active) await until(() => expect(f.assess).toHaveBeenCalledOnce());
      f.assess.mockResolvedValueOnce({ ...answer, text: 'ответить' });
      f.complete.mockImplementationOnce(() => waiting.promise);
      const id = f.submit((active ? '' : mention + ' ') + 'Во сколько встречаемся?');
      await until(() => expect(f.complete).toHaveBeenCalledOnce());
      f.replay(id);
      const late = f.submit(changed ? update : invitation, 42, changed ? f.message(id) : undefined);
      await f.journaled(late);
      const first = JSON.stringify(f.complete.mock.calls[0]![0].messages);
      expect(first).toContain('Встречаемся в семь.');
      expect(first).not.toContain(changed ? update : invitation);
      waiting.resolve(result);
      const trace = await f.trace(id, 7000);
      const sent = f.sends.filter((s) => s.reply_message?.conversation_message_id === id);
      expect(f.complete).toHaveBeenCalledOnce();
      expect(trace.payload.tools).toHaveLength(0);
      if (active && changed) {
        expect(sent).toHaveLength(0);
        expect(trace.payload.publication.status).not.toBe('delivered');
      } else {
        expect(sent.map((s) => s.text)).toEqual([changed ? 'Понял, теперь в восемь.' : 'В семь.']);
        expect(trace.payload.publication.status).toBe('delivered');
      }
      const evidence = f.db
        .prepare(
          'SELECT correction_source AS source,correction_frontier AS edge FROM queue_jobs WHERE id=?',
        )
        .get(trace.jobId) as { source: number | null; edge: number | null };
      expect(evidence.source !== null).toBe(!active && changed);
      if (evidence.source) expect(evidence.edge).toBeGreaterThanOrEqual(evidence.source);
    } finally {
      waiting.resolve(result);
      await f.close();
    }
  },
  15000,
);
test.each(['отзыв', 'ещё одна поправка'])(
  'изменение до первой отправки — %s',
  async (kind) => {
    const f = await fixture({ hold: true });
    const waiting = Promise.withResolvers<LlmResult>();
    try {
      f.complete.mockImplementationOnce(() => waiting.promise);
      const id = f.submit(mention + ' Когда встреча?');
      await until(() => expect(f.complete).toHaveBeenCalledOnce());
      await f.journaled(f.submit(update, 42, f.message(id)));
      waiting.resolve(result);
      await until(() => expect(f.holds).toHaveLength(1));
      if (kind === 'отзыв')
        f.db
          .prepare(
            "INSERT INTO recap_recovery_sources(message_id,chat_id,generation,outcome) SELECT correction_source,chat_id,generation,'deleted' FROM queue_jobs WHERE correction_source IS NOT NULL",
          )
          .run();
      else await f.journaled(f.submit('Теперь в девять.', 42, f.message(id)));
      f.holds[0]!.release();
      const trace = await f.trace(id, 7000);
      expect(trace.payload.publication.status).not.toBe('delivered');
      expect(f.sends).toHaveLength(0);
      expect(f.complete).toHaveBeenCalledOnce();
    } finally {
      waiting.resolve(result);
      await f.close();
    }
  },
  15000,
);
test('после неопределённой отправки пересмотр и доставка не повторяются', async () => {
  const f = await fixture();
  const waiting = Promise.withResolvers<LlmResult>();
  try {
    f.failSend(() => 'unknownAfterDelivery');
    f.complete.mockImplementationOnce(() => waiting.promise);
    const id = f.submit(mention + ' Когда встреча?');
    await until(() => expect(f.complete).toHaveBeenCalledOnce());
    await f.journaled(f.submit(update, 42, f.message(id)));
    waiting.resolve(result);
    const trace = await f.trace(id, 7000);
    expect(trace.payload.publication.status).not.toBe('delivered');
    const count = f.sends.filter((s) => s.text === 'Понял, теперь в восемь.').length;
    expect(count).toBe(1);
    await f.restart(true);
    f.replay(id);
    await f.journaled(f.submit('Спасибо'));
    expect(f.complete).toHaveBeenCalledOnce();
    expect(f.sends.filter((s) => s.text === 'Понял, теперь в восемь.').length).toBeLessThanOrEqual(
      count,
    );
  } finally {
    waiting.resolve(result);
    await f.close();
  }
}, 15000);

test('минимальная трасса не отменяет проверку поздней поправки', async () => {
  const f = await fixture();
  const waiting = Promise.withResolvers<LlmResult>();
  try {
    f.complete.mockImplementationOnce(() => waiting.promise);
    const id = f.submit(mention + ' Когда встреча?');
    await until(() => expect(f.complete).toHaveBeenCalledOnce());
    await f.journaled(f.submit(update, 42, f.message(id)));
    f.db.exec(
      "CREATE TRIGGER refuse_details BEFORE UPDATE ON response_traces WHEN OLD.finished_at IS NULL AND NEW.finished_at IS NOT NULL AND json_extract(NEW.payload,'$.degraded')=0 BEGIN SELECT RAISE(ABORT,'no_details'); END;",
    );
    waiting.resolve(result);
    const trace = await f.trace(id, 7000);
    expect(trace.payload.degraded).toBe(true);
    expect(f.sends.map((row) => row.text)).toEqual(['Понял, теперь в восемь.']);
  } finally {
    waiting.resolve(result);
    await f.close();
  }
}, 15000);

const controls158 = [
  ['Уже перенесли на восемь, вопрос закрыт.', 42, true, true],
  ['Договорились окончательно на восемь. Всем уже написал.', 42, true, true],
  ['В восемь. Решили.', 41, true, true],
  ['Нет, в семь не встречаемся. Восемь утвердили.', 41, true, true],
  ['Я не в городе, без меня.', 42, true, false],
  ['Уже перенесли на восемь, вопрос закрыт.', 42, false, false],
  ['Уже перенесли на восемь, вопрос закрыт.', 41, false, true],
  ['Кто завтра идёт на каток?', 42, false, false],
] as const;
const unchanged = [
  ['Может, в восемь?', 42, true, false],
  ['А если перенесём на восемь?', 42, true, false],
  ['Нет, перенос отменяется. Оставляем семь', 42, true, false],
  ['Ошибка в фамилии, со временем всё верно', 42, true, false],
  ['Кино теперь в 20:00.', 41, true, false],
] as const;
const agreed = [
  ['Всё, на 20:00, согласовано со всеми.', 42, true, '20:00'],
  ['Окей, окончательно в 20:00, всех предупредили.', 41, true, '20:00'],
] as const;
test.each([...unchanged, ...Array.from({ length: 3 }, () => [...controls158, ...agreed]).flat()])(
  'проверка %# — сообщение %s от %i, связь %s',
  async (text, author, linked, changed) => {
    const choice = vi.fn(async () => ({ ...answer, text: '{"mode":"direct"}' }));
    const f = await fixture({ taskChoiceClient: { complete: choice } });
    const waiting = Promise.withResolvers<LlmResult>();
    try {
      await f.journaled(f.submit('Встречаемся в семь.', 43));
      f.complete.mockImplementationOnce(() => waiting.promise);
      const id = f.submit(mention + ' Во сколько встречаемся?', 41);
      await until(() => expect(f.complete).toHaveBeenCalledOnce());
      await f.journaled(f.submit(text, author, linked ? f.message(id) : undefined));
      waiting.resolve(result);
      const trace = await f.trace(id, 12000);
      expect(trace.payload.diagnostics?.review).toBe(changed ? 'changed' : 'kept');
      expect(choice).toHaveBeenCalledTimes(linked && author === 41 ? 1 : 0);
      expect(f.complete).toHaveBeenCalledOnce();
      expect(trace.payload.publication.status).toBe('delivered');
      expect(f.sends.map((m) => m.text)).toEqual([
        changed === '20:00'
          ? 'Понял, теперь в 20:00.'
          : changed
            ? 'Понял, теперь в восемь.'
            : 'В семь.',
      ]);
      expect(f.sends[0]?.reply_message?.conversation_message_id).toBe(id);
    } finally {
      waiting.resolve(result);
      await f.close();
    }
  },
);

test.each([
  'Ошибка в фамилии, со временем всё верно',
  'Окей, окончательно в 20:00, всех предупредили.',
])(
  'связанный ответ останавливает инициативу — %s',
  async (text) => {
    const f = await fixture({ active: true, threshold: 12, limit: 12 });
    const waiting = Promise.withResolvers<LlmResult>();
    try {
      f.assess.mockResolvedValueOnce({ ...answer, text: 'ответить' });
      f.complete.mockImplementationOnce(() => waiting.promise);
      const id = f.submit('Во сколько встречаемся?', 41);
      await until(() => expect(f.complete).toHaveBeenCalledOnce());
      await f.journaled(f.submit(text, 42, f.message(id)));
      waiting.resolve(result);
      expect((await f.trace(id, 7000)).payload.publication.status).not.toBe('delivered');
      expect(f.sends.filter((s) => s.reply_message?.conversation_message_id === id)).toHaveLength(
        0,
      );
    } finally {
      waiting.resolve(result);
      await f.close();
    }
  },
  15000,
);

test.each([32, 33])(
  'предел пересмотра, человеческих реплик %i',
  async (count) => {
    const f = await fixture({ threshold: 12, limit: 12 });
    const waiting = Promise.withResolvers<LlmResult>();
    try {
      f.complete.mockImplementationOnce(() => waiting.promise);
      const id = f.submit(mention + ' Когда встреча?');
      await until(() => expect(f.complete).toHaveBeenCalledOnce());
      const append = f.db.prepare(
        "INSERT INTO messages(chat_id,platform_message_id,user_id,author_name,role,text,timestamp,sender_bot) VALUES(?,?,'vk:50','Вася','user','Про погоду',?,0)",
      );
      for (let i = 0; i < count; i++) append.run(f.scope.chatId, 'bg-' + i, f.start + i);
      waiting.resolve(result);
      const trace = await f.trace(id, 12000);
      expect(trace.payload.diagnostics?.review).toBe(count === 32 ? 'kept' : 'held');
      expect(f.sends.map((m) => m.text)).toEqual(count === 32 ? ['В семь.'] : []);
    } finally {
      waiting.resolve(result);
      await f.close();
    }
  },
  20000,
);
test('уточнение при неподтверждённом новом времени', async () => {
  const f = await fixture();
  const waiting = Promise.withResolvers<LlmResult>();
  try {
    f.complete.mockImplementationOnce(() => waiting.promise);
    const id = f.submit(mention + ' Во сколько встречаемся?');
    await until(() => expect(f.complete).toHaveBeenCalledOnce());
    await f.journaled(f.submit('Время изменили.', 42, f.message(id)));
    waiting.resolve(result);
    const trace = await f.trace(id, 12000);
    expect(trace.payload.diagnostics?.review).toBe('clarified');
    expect(f.sends.map((m) => m.text)).toEqual(['Во сколько теперь встречаемся?']);
  } finally {
    waiting.resolve(result);
    await f.close();
  }
}, 20000);

test.each(['новая поправка', 'выключение', 'поколение'] as const)(
  'перед первой отправкой — %s',
  async (change) => {
    const f = await fixture({ hold: true });
    try {
      f.complete.mockResolvedValueOnce(result);
      const id = f.submit(mention + ' Когда встреча?');
      await until(() => expect(f.holds).toHaveLength(1));
      if (change === 'новая поправка')
        await f.journaled(f.submit('Всё, на 20:00, согласовано со всеми.', 42, f.message(id)));
      if (change === 'выключение') await f.storage.chats.update(f.scope, { enabled: false });
      if (change === 'поколение') {
        f.membership('chat_kick_user', 73, -314);
        await until(() =>
          expect(
            f.db
              .prepare('SELECT state FROM chat_connections WHERE chat_id=?')
              .pluck()
              .get(f.scope.chatId),
          ).toBe('uncertain'),
        );
        expect((await f.connectGroup(peer)).generation).not.toBe(f.scope.generation);
        // Новое поколение получает своё приветствие, старый ответ остаётся удержан.
        expect(f.introductions.map((message) => message.peer_id)).toEqual([peer, peer]);
        expect(f.sends).toHaveLength(0);
      }
      f.holds[0]!.release();
      await f.holds[0]!.finished;
      if (change === 'новая поправка')
        expect((await f.trace(id, 7000)).payload.diagnostics?.review).toBe('held');
      expect(f.sends).toHaveLength(0);
      expect(f.introductions).toHaveLength(change === 'поколение' ? 2 : 1);
      expect(f.sends.some((s) => s.reply_message?.conversation_message_id === id)).toBe(false);
      expect(f.complete).toHaveBeenCalledOnce();
    } finally {
      for (const hold of f.holds) hold.release();
      await f.close();
    }
  },
  15000,
);
test('две конкурирующие поправки до пересмотра удерживают ответ', async () => {
  const f = await fixture();
  const waiting = Promise.withResolvers<LlmResult>();
  try {
    f.complete.mockImplementationOnce(() => waiting.promise);
    const id = f.submit(mention + ' Во сколько встречаемся?');
    await until(() => expect(f.complete).toHaveBeenCalledOnce());
    await f.journaled(f.submit('Всё, на 20:00, согласовано со всеми.', 42, f.message(id)));
    await f.journaled(f.submit('Теперь в девять.', 43, f.message(id)));
    waiting.resolve(result);
    const trace = await f.trace(id, 12000);
    expect(trace.payload.diagnostics?.review).toBe('held');
    expect(f.sends).toHaveLength(0);
  } finally {
    waiting.resolve(result);
    await f.close();
  }
}, 15000);
