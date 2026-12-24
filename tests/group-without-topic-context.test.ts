import { expect, test } from 'vitest';
import { fixture, mention, answer } from './helpers/application-response-fixture';
import {
  applyTopicEdit,
  linkTopicReply,
  topicChoices,
  confirmTopicDelivery,
} from '../src/storage/conversation-topics';
import { controlQuery } from '../src/contracts/cabinet-controls';

test.each(['standard', 'code'] as const)(
  'в группе %s нет карточек при ответах, молчании и повторе',
  async (toolMode) => {
    const app = await fixture({ modelContextTokens: 32768, toolMode, maintainLease: true });
    try {
      const { db, scope } = app;
      const first = app.submit(mention + ' Сыграем в карты? Девятка на столе.');
      await app.trace(first, 15000);
      const snapshot = () =>
        [
          'conversation_topics',
          'topic_messages',
          'topic_facts',
          'topic_inputs',
          'topic_fact_sources',
        ].map((table) => app.db.prepare('SELECT * FROM ' + table).all());
      expect(snapshot()).toEqual([[], [], [], [], []]);
      const source = db
        .prepare('SELECT id FROM messages WHERE chat_id=? AND platform_message_id=?')
        .pluck()
        .get(scope.chatId, String(first)) as number;
      // Восстановленная карточка прежней версии не даёт прав на чтение или запись.
      db.prepare(
        'INSERT INTO conversation_topics(id,chat_id,generation,last_at,last_input) VALUES(1,?,?,?,?)',
      ).run(scope.chatId, scope.generation, Date.now(), source);
      db.prepare('INSERT INTO topic_messages(message_id,topic_id) VALUES(?,1)').run(source);
      db.prepare("INSERT INTO topic_facts VALUES(1,1,'@title','','Скрытая старая карточка')").run();
      db.prepare('INSERT INTO topic_fact_sources VALUES(1,?)').run(source);
      const before = snapshot();
      expect(topicChoices(db, scope, source)).toEqual([]);
      expect(
        applyTopicEdit(db, scope, source, {
          action: 'create',
          title: 'Игра',
          topic: 0,
          revision: 0,
          incoming: [],
          outgoing: [],
          evidence: [],
        }),
      ).toBe('denied');
      const other = app.submit('На встречу приду в семь.', 92, app.message(first));
      await app.journaled(other);
      const id = db
        .prepare('SELECT id FROM messages WHERE chat_id=? AND platform_message_id=?')
        .pluck()
        .get(scope.chatId, String(other)) as number;
      linkTopicReply(db, scope, id, String(first));
      expect(
        confirmTopicDelivery(
          db,
          scope,
          { topic: 1, revision: 1, input: id, evidence: [id], changes: [] },
          ['777'],
        ),
      ).not.toBe(true);
      await app.restart(true);
      const next = app.submit(mention + ' А где девятка?', 41, app.message(first));
      await app.trace(next, 15000);
      app.replay(next);
      await app.journaled(app.submit('Я буду на встрече тоже.', 93));
      expect(snapshot()).toEqual(before);
      const req = app.complete.mock.calls.at(-1)![0];
      expect(JSON.stringify(req)).toContain('Девятка на столе');
      expect(JSON.stringify(req)).not.toMatch(
        /read_topic|respond_topic|conversationTopics|Скрытая старая карточка/u,
      );
      expect(req.tools?.length).toBeGreaterThan(0);
      const query = app.submit(mention + ' /забудь тему «Игра»');
      await app.journaled(query);
      await app.journaled(app.submit('Проверка истории.', 91));
      expect(snapshot()).toEqual(before);
    } finally {
      await app.close();
    }
  },
);
test('запрос с сохранённым билетом удаления темы не проходит проверку кабинета', () => {
  const target = { chatId: 'vk:2000000041', generation: 1 } as const;
  for (const operation of ['local_change', 'owner_change', 'local_prepare', 'owner_prepare']) {
    expect(
      controlQuery(target, {
        operation,
        requestId: 'x'.repeat(24),
        expected: 's'.repeat(43),
        ticket: operation.endsWith('prepare') ? null : 't'.repeat(43),
        action: { kind: 'forget', title: 'Встреча' },
      }),
    ).toBeUndefined();
  }
});
test('поддельная попытка записи через модель не публикует результат', async () => {
  const f = await fixture({ modelContextTokens: 32768 });
  try {
    f.complete
      .mockResolvedValueOnce({
        kind: 'tool_calls',
        calls: [
          {
            name: 'respond_topic',
            id: 'fake',
            arguments: JSON.stringify({ title: 'Карты', answer: 'Сохранил тему.', changes: [] }),
          },
        ],
        text: null,
        usage: answer.usage,
      })
      .mockResolvedValueOnce(answer);
    const trace = await f.trace(f.submit(mention + ' Начнём игру.'), 15000);
    expect(trace.payload.tools.map((t) => t.outcome)).toContain('denied');
    expect(f.sends.map((r) => r.text)).not.toContain('Сохранил тему.');
    expect(f.db.prepare('SELECT * FROM conversation_topics').all()).toEqual([]);
  } finally {
    await f.close();
  }
});
