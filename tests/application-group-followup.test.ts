import { expect, test } from 'vitest';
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
    const f = await fixture({ choices: true, active, threshold: 12, limit: 12 });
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
test('без раскрытия новый выбор не передаётся', async () => {
  const f = await fixture();
  try {
    await ask(f);
    await f.journaled(f.submit('тогда второй'));
    expect(
      f.db
        .prepare('SELECT count(*) FROM group_reply_assessments WHERE followup_question IS NOT NULL')
        .pluck()
        .get(),
    ).toBe(0);
    expect(f.assess).not.toHaveBeenCalled();
  } finally {
    await f.close();
  }
});
test('пара расходуется одним входом, отзыв до публикации исключает ответ', async () => {
  const f = await fixture({ choices: true });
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
    const f = await fixture({ choices: true });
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
  const f = await fixture({ choices: true });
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
