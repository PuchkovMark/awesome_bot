import * as choices from '../src/storage/group-choices';
import { allowChoice, asideCases } from '../src/evals/choice-aside';
import { expect, test, vi } from 'vitest';
import { answer, fixture, mention, until } from './helpers/application-response-fixture';
const question = 'У пруда или в сосновом бору?';
const approve = { ...answer, text: 'ответить' };
type App = Awaited<ReturnType<typeof fixture>>;
async function ask(f: App) {
  f.complete.mockResolvedValueOnce({ ...answer, text: question });
  const start = f.submit(mention + ' Где устроим пикник?');
  await f.published(start);
  return start;
}
test.each(
  [false, true].flatMap((active) =>
    ['тогда второй', 'ладно, тогда второй'].map((text) => ({ active, text })),
  ),
)(
  'выбор в беседе, активный режим $active, $text',
  async ({ active, text }) => {
    const f = await fixture({ active, threshold: 12, limit: 12 });
    try {
      await ask(f);
      expect(f.db.prepare('SELECT question FROM group_choices').get()).toBeDefined();
      if (!active) await f.restart(true);
      f.assess.mockResolvedValueOnce(approve);
      f.complete.mockImplementationOnce(async (r) => {
        const data = JSON.parse(r.messages[0]!.text!);
        const match = data.reply?.text === question && data.current.text === text;
        return { ...answer, text: match ? 'Тогда идём в сосновый бор.' : 'Не вижу выбора.' };
      });
      const id = f.submit(text);
      f.replay(id);
      await f.published(id);
      const req = f.complete.mock.calls.at(-1)![0];
      expect(req.tools?.length ?? 0).toBe(0);
      const gate = JSON.parse(f.assess.mock.calls.at(-1)![0].messages[0]!.text!);
      expect(gate).toMatchObject({ режим: 'выбор', цитата: { текст: question }, соседние: [] });
      expect(f.sends.at(-1)?.reply_message?.conversation_message_id).toBe(id);
      expect(f.sends.at(-1)?.text).toContain('сосновый бор');
      expect(
        f.db
          .prepare(
            'SELECT count(*) FROM group_reply_assessments WHERE followup_question IS NOT NULL',
          )
          .pluck()
          .get(),
      ).toBe(1);
    } finally {
      await f.close();
    }
  },
  15000,
);
test('новый выбор обрабатывается независимо от приветствия', async () => {
  const f = await fixture();
  try {
    f.db.exec("UPDATE chat_introductions SET state='unknown' WHERE kind='introduction'");
    await ask(f);
    await f.journaled(f.submit('тогда второй'));
    await until(() => expect(f.assess).toHaveBeenCalledOnce());
    expect(
      f.db
        .prepare('SELECT count(*) FROM group_reply_assessments WHERE followup_question IS NOT NULL')
        .pluck()
        .get(),
    ).toBe(1);
  } finally {
    await f.close();
  }
});
test('пара расходуется одним входом, отзыв до публикации исключает ответ', async () => {
  const f = await fixture({});
  try {
    await ask(f);
    f.assess.mockResolvedValueOnce(approve);
    f.complete.mockImplementationOnce(async () => {
      f.db
        .prepare(
          "INSERT INTO recap_recovery_sources(message_id,chat_id,generation,outcome) SELECT question,chat_id,generation,'deleted' FROM group_choices",
        )
        .run();
      return { ...answer, text: 'Редкий выбор.' };
    });
    const first = f.submit('тогда второй');
    const second = f.submit('первый');
    await f.journaled(second);
    await until(() => expect(f.complete).toHaveBeenCalledTimes(2));
    await f.trace(first, 7000);
    expect(f.assess).toHaveBeenCalledOnce();
    expect(f.sends.some((s) => s.text === 'Редкий выбор.')).toBe(false);
  } finally {
    await f.close();
  }
}, 15000);
test.each([0, 3, 4, 91])(
  'граница продолжения, помехи или истечение %i',
  async (n) => {
    const f = await fixture({});
    try {
      await ask(f);
      if (n === 91) f.db.prepare('UPDATE group_choices SET confirmed_at=confirmed_at-91000').run();
      else for (let i = 0; i < n; i++) await f.journaled(f.submit('Кот опять в коробке ' + i, 42));
      f.assess.mockResolvedValueOnce(approve);
      const id = f.submit('тогда второй');
      if (n <= 3) {
        await f.published(id);
        expect(JSON.parse(f.assess.mock.calls.at(-1)![0].messages[0]!.text!).соседние).toHaveLength(
          n,
        );
      } else {
        await f.journaled(id);
        expect(f.db.prepare('SELECT consumed FROM group_choices').pluck().get()).toBeNull();
        expect(f.assess).not.toHaveBeenCalled();
      }
    } finally {
      await f.close();
    }
  },
  12000,
);

test.each(['имя', 'reply'])('обычный маршрут сохраняется — %s', async (kind) => {
  const f = await fixture({});
  try {
    await ask(f);
    f.assess.mockResolvedValueOnce(approve);
    const id =
      kind === 'имя'
        ? f.submit('Пенёк, тогда второй')
        : f.submit('тогда второй', 41, f.message(f.sends.at(-1)!.conversation_message_id));
    await f.published(id);
    expect(f.db.prepare('SELECT consumed FROM group_choices').pluck().get()).toBeNull();
    expect(f.sends.at(-1)?.reply_message?.conversation_message_id).toBe(id);
  } finally {
    await f.close();
  }
});

// Подменяется только вход в опыт. Оценщик, очередь, подтверждение и повтор — приложение.
test.each(['answer', 'silence', 'failed', 'lost', 'revoked'] as const)(
  'опыт 177, полная история и исход %s',
  async (mode) => {
    const f = await fixture({ limit: 12, threshold: 12, modelContextTokens: 32768 });
    const { input } = asideCases()[15]!;
    const [remark, objection, chess] = input.between;
    const text = 'Тогда за мороженым. Комарам ни слова 😄';
    const real = choices.openChoice;
    const spy = vi.spyOn(choices, 'openChoice');
    try {
      const boris = f.submit('Забрал игры из клуба.', 44);
      await f.journaled(boris);
      f.complete.mockResolvedValueOnce({ ...answer, text: input.quote.text });
      await f.published(f.submit(mention + ' Предложи два варианта для вечера в парке.', 41));
      const pair = f.db
        .prepare(
          'SELECT question,original,confirmed_at AS confirmed FROM group_choices WHERE chat_id=? AND generation=? AND consumed IS NULL',
        )
        .get(f.scope.chatId, f.scope.generation) as NonNullable<ReturnType<typeof real>>;
      expect(pair).toBeDefined();
      const asideId = f.submit(remark!.text, 41);
      await f.journaled(asideId);
      await f.journaled(f.submit(objection!.text, 42));
      await f.journaled(f.submit(chess!.text, 43, f.message(boris)));
      expect(f.assess).not.toHaveBeenCalled();
      // Временная БД содержит единственную пару. Связь с Борисом проверяется по журналу.
      const between = f.db
        .prepare(
          "SELECT text,user_id AS author,reply_to_message_id AS parent FROM personal_visible_messages WHERE chat_id=? AND id>? AND role='user' ORDER BY id",
        )
        .all(f.scope.chatId, pair.question);
      expect(between).toEqual(
        input.between.map((r, i) => ({
          text: r.text,
          author: 'vk:' + (41 + i),
          parent: i === 2 ? String(boris) : null,
        })),
      );
      expect(allowChoice('addressed', input)).toBe(true);
      let baseline: ReturnType<typeof real> = undefined;
      spy.mockImplementationOnce((...args) => {
        baseline = real(...args);
        return pair;
      });
      f.assess.mockResolvedValueOnce({
        ...answer,
        text: mode === 'silence' ? 'промолчать' : mode === 'failed' ? 'сбой' : 'ответить',
      });
      f.complete.mockImplementationOnce(async () => {
        if (mode === 'revoked')
          f.db
            .prepare(
              "INSERT INTO recap_recovery_sources(message_id,chat_id,generation,outcome) SELECT id,?,?,'deleted' FROM messages WHERE chat_id=? AND platform_message_id=?",
            )
            .run(f.scope.chatId, f.scope.generation, f.scope.chatId, String(asideId));
        return { ...answer, text };
      });
      if (mode === 'lost') f.failSend(() => 'unknownAfterDelivery');
      const id = f.submit(input.current.text, 41);
      f.replay(id);
      if (mode === 'failed' || mode === 'silence') {
        await until(() =>
          expect(
            f.db
              .prepare('SELECT outcome FROM group_reply_assessments WHERE followup_question=?')
              .pluck()
              .get(pair.question),
          ).toBe(mode),
        );
        expect(f.complete).toHaveBeenCalledOnce();
      } else {
        const trace = await f.trace(id, 9000);
        expect(trace.payload.publication.status === 'delivered').toBe(mode === 'answer');
        expect(f.complete).toHaveBeenCalledTimes(2);
        const req = f.complete.mock.calls[1]![0];
        expect(req.tools?.length ?? 0).toBe(0);
        const data = JSON.parse(req.messages[0]!.text!);
        expect(data.reply.text).toBe(input.quote.text);
        expect(data.current.text).toBe(input.current.text);
        expect(JSON.stringify(data.history)).toContain(remark!.text);
        if (mode === 'lost') {
          await f.restart(true);
          f.replay(id);
          await f.journaled(f.submit('Спасибо', 42));
          expect(f.complete).toHaveBeenCalledTimes(2);
        }
      }
      expect(baseline).toBeUndefined();
      expect(f.assess).toHaveBeenCalledOnce();
      const gate = JSON.parse(f.assess.mock.calls[0]![0].messages[0]!.text!);
      expect(gate.режим).toBe('выбор');
      expect(gate.соседние.map((m: { текст: string }) => m.текст)).toEqual(
        input.between.map((m) => m.text),
      );
      expect(gate.исходная.автор).toBe(gate.соседние[0].автор);
      expect(
        f.sends.filter((m) => m.text === text).map((m) => m.reply_message?.conversation_message_id),
      ).toEqual(mode === 'answer' || mode === 'lost' ? [id] : []);
    } finally {
      spy.mockRestore();
      await f.close();
    }
  },
  20000,
);

test.each(['silent', 'выключение', 'смена режима'] as const)(
  'после подтверждения вопроса — %s',
  async (change) => {
    const f = await fixture({});
    try {
      await ask(f);
      if (change === 'выключение') await f.storage.chats.update(f.scope, { enabled: false });
      else await f.storage.chats.update(f.scope, { responseMode: 'silent' });
      if (change === 'смена режима')
        await f.storage.chats.update(f.scope, { responseMode: 'normal' });
      const id = f.submit('тогда второй');
      if (change === 'выключение') {
        f.submit('/персонаж', 41, undefined, 41);
        await until(() => expect(f.sends.some((m) => m.peer_id === 41)).toBe(true));
        expect(
          f.db
            .prepare('SELECT id FROM messages WHERE chat_id=? AND platform_message_id=?')
            .get(f.scope.chatId, String(id)),
        ).toBeUndefined();
      } else await f.journaled(id);
      expect(f.db.prepare('SELECT consumed FROM group_choices').pluck().get()).toBeNull();
      expect(f.assess).not.toHaveBeenCalled();
      expect(f.complete).toHaveBeenCalledOnce();
    } finally {
      await f.close();
    }
  },
  12000,
);

test('личка после шутки остаётся самостоятельным разговором', async () => {
  const f = await fixture({});
  try {
    await ask(f);
    await f.journaled(f.submit('Комарам тоже надо выслать приглашения 😅', 41));
    f.submit('/персонаж', 41, undefined, 41);
    await until(() => expect(f.sends.some((m) => m.peer_id === 41)).toBe(true));
    const id = f.submit('ладно, тогда второй', 41, undefined, 41);
    const trace = await f.trace(id, 9000, 41);
    expect(trace.payload.publication.status).toBe('delivered');
    expect(f.assess).not.toHaveBeenCalled();
    expect(JSON.stringify(f.complete.mock.calls.at(-1)![0].messages)).not.toMatch(
      /сосновом бору|Комарам/,
    );
    expect(f.sends.at(-1)?.peer_id).toBe(41);
    expect(f.db.prepare('SELECT consumed FROM group_choices').pluck().get()).toBeNull();
  } finally {
    await f.close();
  }
}, 15000);
