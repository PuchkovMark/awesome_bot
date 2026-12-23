import { expect, test } from 'vitest';
import { actionFixture, actionWording, toolCall } from './helpers/application-chat-actions';
import { answer, mention, group } from './helpers/application-response-fixture';
import { messageHash } from '../src/storage/pin-requests';

const old = 'Встреча клуба в 18:00. Билеты на https://example.org/program?a=1';
const fresh = old.replace('18:00', '19:30');
const announcement = 'Объявление. Встреча клуба в 19:30.';
const challenge = 'Ошибка, исправь время встречи на 19:30!';
const correct = toolCall('correct_reply', { before: '18:00', after: '19:30' });
type Fixture = Awaited<ReturnType<typeof actionFixture>>;
async function seed(f: Fixture, organizer = 73, declaration = announcement) {
  const source = f.submit(declaration, organizer);
  await f.journaled(source);
  f.complete.mockResolvedValueOnce({ ...answer, text: old });
  const question = f.submit(mention + ' Во сколько встреча клуба?', 41);
  await f.trace(question);
  const parent = f.sends[0]!;
  expect(parent.text).toBe(old);
  expect(f.db.prepare('SELECT author,version FROM ordinary_replies').all()).toEqual([
    { author: 'vk:-' + group, version: 1 },
  ]);
  return { parent, source };
}
test('Подтверждённая правка хранит время и текст выбранного персонажа вместе с его хешем', async () => {
  const f = await actionFixture(['edit'], { personaReplies: actionWording() });
  try {
    const { parent } = await seed(f);
    f.complete.mockResolvedValueOnce(correct);
    await f.trace(f.submit(challenge, 42, parent));
    const text = 'Сверимся!\n' + fresh;
    expect(f.requests[0]?.text).toBe(text);
    expect(
      f.db
        .prepare(
          'SELECT m.text,o.digest FROM messages m JOIN ordinary_replies o ON o.response_id=m.id',
        )
        .get(),
    ).toEqual({ text, digest: messageHash(text) });
  } finally {
    await f.close();
  }
});

test.each([challenge, 'На часах должно стоять 19:30, обнови'])(
  'поправка проверяется по объявлению, меняется только время и индекс — %s',
  async (request) => {
    const f = await actionFixture(['edit']);
    try {
      const { parent } = await seed(f);
      f.complete.mockResolvedValueOnce(correct);
      const trace = await f.trace(f.submit(request, 42, parent));
      expect(trace.payload.publication.status).toBe('delivered');
      expect(f.requests).toMatchObject([
        {
          kind: 'edit',
          purpose: 'reply',
          version: 1,
          target: String(parent.conversation_message_id),
          targetHash: messageHash(old),
          text: fresh,
        },
      ]);
      expect(f.sends).toHaveLength(1);
      expect(
        f.db
          .prepare(
            'SELECT m.text,m.reply_to_message_id AS parent,o.version FROM ordinary_replies o JOIN messages m ON o.response_id=m.id',
          )
          .get(),
      ).toEqual({
        text: fresh,
        parent: String(parent.reply_message!.conversation_message_id),
        version: 2,
      });
      expect(
        f.db
          .prepare(
            "SELECT count(*) FROM messages_fts f JOIN ordinary_replies o ON o.response_id=f.rowid WHERE messages_fts MATCH '18'",
          )
          .pluck()
          .get(),
      ).toBe(0);
      expect(
        f.db
          .prepare(
            "SELECT count(*) FROM messages_fts f JOIN ordinary_replies o ON o.response_id=f.rowid WHERE messages_fts MATCH '30'",
          )
          .pluck()
          .get(),
      ).toBe(1);
      await f.restart(true);
      await f.trace(f.submit(mention + ' Когда встреча клуба?', 41));
      expect(JSON.stringify(f.complete.mock.calls.at(-1)![0].messages)).toContain('19:30');
    } finally {
      await f.close();
    }
  },
);
test.each([
  'не организатор',
  'другая встреча',
  'ложная поправка',
  'цитата',
  'два варианта в просьбе',
  'ссылка',
  'два времени',
  'противоречие',
  'подмена версии',
  'другой помощник',
  'вложение',
  'удаление',
])('не редактируем при сомнении — %s', async (scenario) => {
  const f = await actionFixture(['edit']);
  try {
    const { parent, source } = await seed(
      f,
      scenario === 'не организатор' ? 45 : 73,
      scenario === 'другая встреча'
        ? 'Встреча штаба в 19:30.'
        : scenario === 'два времени'
          ? 'Встреча клуба в 19:30 или 20:30.'
          : announcement,
    );
    if (scenario === 'противоречие') await f.journaled(f.submit('Встреча клуба в 20:00.', 45));
    if (scenario === 'подмена версии')
      f.db
        .prepare(
          'UPDATE messages SET text=? WHERE id IN (SELECT response_id FROM ordinary_replies)',
        )
        .run(old + '!');
    if (scenario === 'другой помощник') f.db.prepare('DELETE FROM ordinary_replies').run();
    if (scenario === 'вложение')
      f.db
        .prepare(
          'UPDATE messages SET attachment_count=1 WHERE id IN (SELECT response_id FROM ordinary_replies)',
        )
        .run();
    if (scenario === 'удаление')
      f.db.prepare('DELETE FROM messages WHERE platform_message_id=?').run(String(source));
    f.complete.mockResolvedValueOnce(
      scenario === 'ложная поправка'
        ? toolCall('correct_reply', { before: '18:00', after: '20:00' })
        : scenario === 'ссылка'
          ? toolCall('correct_reply', {
              before: '18:00',
              after: '19:30',
              url: 'https://example.invalid',
            })
          : correct,
    );
    await f.trace(
      f.submit(
        scenario === 'цитата'
          ? 'Он сказал «исправь на 19:30»'
          : scenario === 'два варианта в просьбе'
            ? 'По-моему, должно быть 19:30 или 20:00'
            : scenario === 'ложная поправка'
              ? 'Исправь время на 20:00'
              : challenge,
        42,
        parent,
      ),
    );
    expect(f.requests).toHaveLength(0);
    expect(f.db.prepare('SELECT count(*) FROM reply_actions').pluck().get()).toBe(0);
  } finally {
    await f.close();
  }
});
test.each(['unknown', 'rejected'] as const)(
  'отказ даёт одну поправку, неизвестный исход ждёт сверки — %s',
  async (status) => {
    const f = await actionFixture(['edit']);
    try {
      const { parent } = await seed(f);
      f.complete.mockResolvedValueOnce(correct);
      f.answers.push({ status });
      await f.trace(f.submit(challenge, 42, parent));
      expect(f.requests).toHaveLength(1);
      expect(f.sends).toHaveLength(status === 'unknown' ? 1 : 2);
      if (status === 'rejected') expect(f.sends.at(-1)?.text).toContain('19:30');
      expect(f.db.prepare('SELECT version FROM ordinary_replies').pluck().get()).toBe(1);
      expect(f.db.prepare('SELECT state FROM reply_actions').pluck().get()).toBe(status);
      if (status === 'unknown') {
        f.complete.mockResolvedValueOnce(correct);
        await f.trace(f.submit(challenge, 43, parent));
        expect(f.requests).toHaveLength(1);
      }
    } finally {
      await f.close();
    }
  },
);

test.each(['А может, в 19:30?', 'Теперь напиши от себя про 19:30'])(
  'можно выбрать обычный ответ вместо доступной правки — %s',
  async (text) => {
    const f = await actionFixture(['edit']);
    try {
      const { parent } = await seed(f);
      f.complete.mockResolvedValueOnce(answer);
      await f.trace(f.submit(text, 42, parent));
      expect(f.complete.mock.calls.at(-1)?.[0].tools?.map((t) => t.name)).toContain(
        'correct_reply',
      );
      expect(f.sends).toHaveLength(2);
      expect(f.requests).toEqual([]);
    } finally {
      await f.close();
    }
  },
);
