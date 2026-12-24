import { decisionReader } from '../src/storage/context-reader';
import { topicLifetime } from '../src/contracts/conversation-topic';
import Database from 'better-sqlite3';
import { afterAll, afterEach, expect, test, vi } from 'vitest';
import type { ConnectionScope, UserId } from '../src/contracts/index';
import type { TopicEdit, TopicReceipt } from '../src/contracts/conversation-topic';
import { migrate } from '../src/storage/migrate';
import { migrations } from '../src/storage/migrations/index';
import {
  applyTopicEdit,
  confirmTopicDelivery,
  linkTopicReply,
  topicChoices,
  topicDetails,
  topicEvidence,
} from '../src/storage/conversation-topics';
import { meetingEvidence } from '../src/storage/discussion-evidence';
import { ensurePrivateContext } from '../src/storage/private-context-scope';
import { pruneHistoryMessages } from '../src/storage/history-retention-store';
import { storageFixture } from './helpers/storage-fixture';
const scope = { chatId: 'test:a', generation: 1 } as unknown as ConnectionScope;
const files = storageFixture();
const now = Date.now();
const opened: Database.Database[] = [];
afterEach(() => {
  for (const db of opened.splice(0)) if (db.open) db.close();
  vi.restoreAllMocks();
});
afterAll(() => files.cleanup());
function open(path = ':memory:') {
  const db = new Database(path);
  opened.push(db);
  db.pragma('foreign_keys=ON');
  migrate(db, migrations.slice(0, 68));
  migrate(db);
  db.prepare(
    "INSERT INTO chat_connections(chat_id,generation,revision,state) VALUES(?,1,0,'active')",
  ).run(scope.chatId);
  ensurePrivateContext(db, scope.chatId, now);
  db.exec(`CREATE TRIGGER attach_test_context AFTER INSERT ON messages BEGIN
    INSERT INTO private_context_messages SELECT NEW.id,h.chat_id,h.generation,h.active FROM private_context_heads h WHERE h.chat_id=NEW.chat_id;
    END`);
  return db;
}
function message(
  db: Database.Database,
  n: number,
  user = 'test:m',
  role = 'user',
  text = 'Реплика ' + n,
) {
  db.prepare(
    'INSERT INTO messages(id,chat_id,platform_message_id,user_id,author_name,role,text,timestamp) VALUES(?,?,?,?,?,?,?,?)',
  ).run(n, scope.chatId, String(n), user, 'Участник', role, text, now);
}
const create: TopicEdit = {
  action: 'create',
  topic: 0,
  revision: 0,
  title: 'Партия',
  incoming: [{ key: 'девятка', before: null, value: 'у игрока', sources: [] }],
  outgoing: [],
  evidence: [],
};
const edit = (r: TopicReceipt, patch: Partial<TopicEdit>): TopicEdit =>
  ({
    ...create,
    title: undefined,
    ...r,
    action: 'update',
    incoming: [],
    outgoing: [],
    ...patch,
  }) as TopicEdit;
function requestForget(
  db: Database.Database,
  n: number,
  topic: TopicReceipt,
  userId: UserId = 'test:m',
  text = '/забудь тему «Партия».',
  evidence: number[] = [],
) {
  message(db, n, userId, 'user', text);
  return edit(topic, { action: 'forget', forgetRequest: { userId, text }, evidence });
}

test('миграция с 68, повторное открытие, конкурирующая версия и однократное подтверждение собственного хода', () => {
  let db = open(files.path);
  message(db, 1);
  const r = applyTopicEdit(db, scope, 1, create) as TopicReceipt;
  expect(r.topic).toBe(1);
  db.close();
  db = new Database(files.path);
  opened.push(db);
  db.pragma('foreign_keys=ON');
  message(db, 2);
  const outgoing = [{ key: 'девятка', before: 'у игрока', value: 'в отбое', sources: [1] }];
  const next = applyTopicEdit(db, scope, 2, edit(r, { outgoing })) as TopicReceipt;
  expect(topicDetails(db, scope, 1, 2)?.changes[0]?.value).toBe('у игрока');
  message(db, 3);
  expect(applyTopicEdit(db, scope, 3, edit(r, { outgoing }))).toBe('conflict');
  expect(applyTopicEdit(db, scope, 2, edit(r, { outgoing }))).toBe('conflict');
  message(db, 4, 'test:bot', 'assistant');
  confirmTopicDelivery(db, scope, next, ['4']);
  confirmTopicDelivery(db, scope, next, ['4']);
  expect(topicDetails(db, scope, 1, 4)?.changes[0]?.value).toBe('в отбое');
  expect(topicChoices(db, { ...scope, generation: 2 }, 4)).toEqual([]);
  expect(topicChoices(db, { ...scope, chatId: 'test:b' }, 4)).toEqual([]);
});
test.each([false, true])(
  'забывание: поздний участник или администратор %s; просьба постороннего и повтор после удаления',
  (admin) => {
    const db = open();
    message(db, 1);
    const r = applyTopicEdit(db, scope, 1, create) as TopicReceipt;
    message(db, 2, 'test:later');
    const next = applyTopicEdit(db, scope, 2, edit(r, {})) as TopicReceipt;
    const denied = requestForget(db, 3, next, 'test:other');
    linkTopicReply(db, scope, 3, '1');
    expect(applyTopicEdit(db, scope, 3, denied)).toBe('denied');
    const forget = requestForget(db, 4, next, admin ? 'test:admin' : 'test:later');
    expect(applyTopicEdit(db, scope, 4, forget, admin)).toBe('forgotten');
    expect(topicChoices(db, scope, 4)).toEqual([]);
    expect(applyTopicEdit(db, scope, 1, create)).toBe('conflict');
    message(db, 5);
    const replacement = applyTopicEdit(db, scope, 5, create) as TopicReceipt;
    expect(
      applyTopicEdit(
        db,
        scope,
        4,
        { ...forget, topic: replacement.topic, revision: replacement.revision },
        true,
      ),
    ).toBe('conflict');
    expect(topicChoices(db, scope, 5)).toMatchObject([{ id: replacement.topic, title: 'Партия' }]);
    expect(db.prepare('SELECT count(*) FROM messages').pluck().get()).toBe(5);
  },
);
test('закрытый итог теряет отозванный источник; точная граница доступности до очистки', () => {
  const db = open();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
  message(db, 1);
  const r = applyTopicEdit(db, scope, 1, create) as TopicReceipt;
  message(db, 2);
  applyTopicEdit(
    db,
    scope,
    2,
    edit(r, { action: 'close', summary: 'Миша выиграл', evidence: [1] }),
  );
  expect(topicChoices(db, scope, 3)).toEqual([]);
  expect(topicDetails(db, scope, 1, 3)?.changes.map((c) => c.value)).toEqual(['Миша выиграл']);
  db.prepare(
    "INSERT INTO recap_recovery_sources(message_id,chat_id,generation,outcome) VALUES(2,?,1,'deleted')",
  ).run(scope.chatId);
  expect(topicDetails(db, scope, 1, 3)?.changes).toEqual([]);
  clock.mockReturnValue(now + topicLifetime - 1);
  expect(topicChoices(db, scope, 3, true)).toHaveLength(1);
  clock.mockReturnValue(now + topicLifetime);
  expect(topicChoices(db, scope, 3, true)).toEqual([]);
  pruneHistoryMessages(db, topicLifetime * 2, Date.now());
  expect(db.prepare('SELECT count(*) FROM conversation_topics').pluck().get()).toBe(0);
});

test('итог собственного последнего хода опирается на каждую часть доставленного ответа', () => {
  const db = open();
  message(db, 1);
  const r = applyTopicEdit(db, scope, 1, create) as TopicReceipt;
  message(db, 2);
  const next = applyTopicEdit(
    db,
    scope,
    2,
    edit(r, { outgoing: [{ key: 'девятка', before: 'у игрока', value: 'отбой', sources: [1] }] }),
  ) as TopicReceipt;
  const finish = { ...next, summary: 'Партия окончена' };
  message(db, 3, 'test:bot', 'assistant');
  expect(topicDetails(db, scope, r.topic, 3)?.closed).toBe(false);
  message(db, 4, 'test:bot', 'assistant');
  confirmTopicDelivery(db, scope, finish, ['3', '4']);
  expect(topicDetails(db, scope, r.topic, 4)?.changes.map((c) => c.value)).toEqual([
    'Партия окончена',
  ]);
  db.prepare('DELETE FROM messages WHERE id=3').run();
  expect(topicDetails(db, scope, r.topic, 4)?.changes).toEqual([]);
});

test('для удаления подходит собственный прежний ответ в связанной цепочке, просьба постороннего не создаёт участие', () => {
  const db = open();
  message(db, 1);
  const r = applyTopicEdit(db, scope, 1, create) as TopicReceipt;
  message(db, 2, 'test:later');
  linkTopicReply(db, scope, 2, '1');
  const first = requestForget(db, 3, r, 'test:other', undefined, [2]);
  linkTopicReply(db, scope, 3, '1');
  expect(applyTopicEdit(db, scope, 3, first)).toBe('denied');
  const second = requestForget(db, 4, r, 'test:other', undefined, [3]);
  expect(applyTopicEdit(db, scope, 4, second)).toBe('denied');
  const contributor = requestForget(db, 5, r, 'test:later', undefined, [2]);
  expect(applyTopicEdit(db, scope, 5, contributor)).toBe('forgotten');
});

test('у одного участника могут быть партия, покупка и новая партия с другим положением', () => {
  const db = open();
  message(db, 1);
  const game = applyTopicEdit(db, scope, 1, create) as TopicReceipt;
  message(db, 2);
  const purchase = applyTopicEdit(db, scope, 2, {
    ...create,
    title: 'Ноутбук',
    incoming: [{ key: 'бюджет', before: null, value: '70 тысяч', sources: [] }],
  }) as TopicReceipt;
  message(db, 3);
  applyTopicEdit(
    db,
    scope,
    3,
    edit(game, { action: 'close', summary: 'Первую партию выиграла Лена' }),
  );
  message(db, 4);
  const second = applyTopicEdit(db, scope, 4, {
    ...create,
    title: 'Вторая партия',
    incoming: [],
  }) as TopicReceipt;
  expect(topicDetails(db, scope, second.topic, 4)?.changes).toEqual([]);
  expect(topicDetails(db, scope, purchase.topic, 4)?.changes.map((r) => r.key)).toEqual(['бюджет']);
  expect(topicChoices(db, scope, 4).map((r) => r.id)).toEqual([second.topic, purchase.topic]);
  expect(topicDetails(db, scope, game.topic, 4)?.changes.map((r) => r.value)).toEqual([
    'Первую партию выиграла Лена',
  ]);
});

test('отзыв заголовка скрывает его текст и сохраняет независимые условия последующих ходов', () => {
  const db = open();
  message(db, 1);
  const game = applyTopicEdit(db, scope, 1, create) as TopicReceipt;
  message(db, 2);
  applyTopicEdit(
    db,
    scope,
    2,
    edit(game, { incoming: [{ key: 'валет', before: null, value: 'у Лены', sources: [] }] }),
  );
  db.prepare(
    "INSERT INTO recap_recovery_sources(message_id,chat_id,generation,outcome) VALUES(1,?,1,'deleted')",
  ).run(scope.chatId);
  expect(topicChoices(db, scope, 3).map((r) => r.title)).toEqual(['Тема 1']);
  expect(topicDetails(db, scope, game.topic, 3)?.changes.map((r) => r.key)).toEqual(['валет']);
});

test('удаление сверяет основание, исходный текст, автора, область, версию и выбранную тему', () => {
  const db = open();
  message(db, 1);
  const game = applyTopicEdit(db, scope, 1, create) as TopicReceipt;
  message(db, 2);
  const other = applyTopicEdit(db, scope, 2, {
    ...create,
    title: 'Партия в шахматы',
  }) as TopicReceipt;
  message(db, 3);
  const current = applyTopicEdit(db, scope, 3, edit(game, {})) as TopicReceipt;
  const denied = requestForget(
    db,
    4,
    current,
    'test:m',
    'Не удаляй тему «Партия». Где остановились?',
  );
  const request = requestForget(db, 5, current);
  const state = () => ({
    topics: db.prepare('SELECT * FROM conversation_topics ORDER BY id').all(),
    facts: db.prepare('SELECT * FROM topic_facts ORDER BY id').all(),
    sources: db.prepare('SELECT * FROM topic_fact_sources ORDER BY fact_id, message_id').all(),
  });
  const before = state();
  expect(applyTopicEdit(db, scope, 4, denied, true)).toBe('clarify');
  expect(applyTopicEdit(db, scope, 5, edit(current, { action: 'close', summary: 'Финал' }))).toBe(
    'clarify',
  );
  expect(applyTopicEdit(db, scope, 5, edit(current, {}))).toBe('clarify');
  expect(applyTopicEdit(db, scope, 4, request, true)).toBe('conflict');
  expect(applyTopicEdit(db, scope, 5, edit(current, { action: 'forget' }), true)).toBe('conflict');
  expect(
    applyTopicEdit(
      db,
      scope,
      5,
      { ...request, forgetRequest: { ...request.forgetRequest!, userId: 'test:admin' } },
      true,
    ),
  ).toBe('conflict');
  expect(applyTopicEdit(db, scope, 5, { ...request, revision: game.revision })).toBe('conflict');
  expect(applyTopicEdit(db, { ...scope, generation: 2 }, 5, request, true)).toBe('denied');
  expect(applyTopicEdit(db, { ...scope, chatId: 'test:b' }, 5, request, true)).toBe('denied');
  expect(
    applyTopicEdit(db, scope, 5, { ...request, topic: other.topic, revision: other.revision }),
  ).toBe('clarify');
  expect(state()).toEqual(before);
  expect(applyTopicEdit(db, scope, 5, request)).toBe('forgotten');
  expect(topicChoices(db, scope, 5)).toMatchObject([{ id: other.topic }]);
});

test.each([false, true])(
  'одноимённая тема вне первой страницы или в архиве (%s) требует уточнения',
  (archived) => {
    const db = open();
    message(db, 1);
    const game = applyTopicEdit(db, scope, 1, create) as TopicReceipt;
    message(db, 2);
    if (archived) applyTopicEdit(db, scope, 2, edit(game, { action: 'close', summary: 'Итог' }));
    for (let id = 3; id <= 10; id++) {
      message(db, id);
      applyTopicEdit(db, scope, id, { ...create, title: 'Другая ' + id });
    }
    message(db, 11);
    const latest = applyTopicEdit(db, scope, 11, { ...create, title: '  ПАРТИЯ ' }) as TopicReceipt;
    const request = requestForget(db, 12, latest);
    const page = topicChoices(db, scope, 12);
    expect(page).toHaveLength(8);
    expect(page.map((t) => t.id)).not.toContain(game.topic);
    expect(topicChoices(db, scope, 12, archived, archived ? 0 : 8).map((t) => t.id)).toContain(
      game.topic,
    );
    expect(applyTopicEdit(db, scope, 12, request, true)).toBe('clarify');
    expect(topicChoices(db, scope, 12)).toEqual(page);
    expect(topicDetails(db, scope, game.topic, 12)?.closed).toBe(archived);
  },
);

test('скрытый заголовок нельзя выбрать по прежнему имени или служебной подписи', () => {
  const db = open();
  message(db, 1);
  const game = applyTopicEdit(db, scope, 1, create) as TopicReceipt;
  message(db, 2);
  const next = applyTopicEdit(
    db,
    scope,
    2,
    edit(game, { incoming: [{ key: 'новость', before: null, value: 'перерыв', sources: [] }] }),
  ) as TopicReceipt;
  db.prepare(
    "INSERT INTO recap_recovery_sources(message_id,chat_id,generation,outcome) VALUES(1,?,1,'deleted')",
  ).run(scope.chatId);
  expect(topicChoices(db, scope, 2)).toMatchObject([{ title: 'Тема 1' }]);
  const request = requestForget(db, 3, next);
  expect(applyTopicEdit(db, scope, 3, request, true)).toBe('clarify');
  const label = requestForget(db, 4, next, 'test:m', '/забудь тему «Тема 1»');
  expect(applyTopicEdit(db, scope, 4, label, true)).toBe('clarify');
  message(db, 5);
  const visible = applyTopicEdit(db, scope, 5, create) as TopicReceipt;
  const valid = requestForget(db, 6, visible);
  expect(applyTopicEdit(db, scope, 6, valid)).toBe('forgotten');
  expect(topicChoices(db, scope, 6)).toMatchObject([{ id: next.topic, title: 'Тема 1' }]);
});

test.each([true, false])(
  'решения в порядке журнала после перезапуска, последней была пауза %s',
  (pause) => {
    const path = files.path + '.order' + Number(pause);
    let db = open(path);
    const outcomes = ['На паузе', 'Утвердили опытный модуль'];
    if (pause) outcomes.reverse();
    message(db, 1, 'test:u', 'user', outcomes[0]);
    const r = applyTopicEdit(db, scope, 1, create) as TopicReceipt;
    for (const [id, text] of [
      'А если там?',
      outcomes[1]!,
      'Что решили?',
      'После вопроса',
    ].entries()) {
      message(db, id + 2, 'test:v', 'user', text);
      linkTopicReply(db, scope, id + 2, '1');
    }
    db.prepare('UPDATE messages SET timestamp=? WHERE id=5').run(now - 20000);
    linkTopicReply(db, scope, 5, '1');
    db.close();
    db = new Database(path);
    opened.push(db);
    const before = db.prepare('SELECT total_changes()').pluck().get();
    const view = topicEvidence(db, scope, r.topic, 4)!;
    expect(view.rows.map((x) => x.text)).toEqual([outcomes[0], 'А если там?', outcomes[1]]);
    expect(view.incomplete).toBe(false);
    expect(topicEvidence(db, { ...scope, chatId: 'test:b' }, r.topic, 4)).toBeUndefined();
    expect(topicEvidence(db, { ...scope, generation: 2 }, r.topic, 4)).toBeUndefined();
    expect(db.prepare('SELECT total_changes()').pluck().get()).toBe(before);
  },
);

test('внутренняя сверка от середины возвращает предков, соседние ответы и уважает границы', () => {
  const db = open();
  const append = (n: number, parent?: number) => {
    message(db, n);
    if (parent)
      db.prepare('UPDATE messages SET reply_to_message_id=? WHERE id=?').run(String(parent), n);
  };
  append(1);
  for (let n = 2; n <= 6; n++) append(n, n - 1);
  append(7, 1);
  const reader = decisionReader(db, scope, 8);
  expect(reader.branch(5)?.rows.map((r) => r.id)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  expect(reader.branch(5)?.incomplete).toBe(false);
  expect(reader.branch(6)?.incomplete).toBe(true);
  append(8, 1);
  db.prepare('UPDATE messages SET timestamp=100 WHERE id=8').run();
  expect(reader.branch(1)?.rows.at(-1)?.id).toBe(7);
  expect(reader.branch(8)).toBeUndefined();
  db.prepare(
    "INSERT INTO recap_recovery_sources(message_id,chat_id,generation,outcome) VALUES(3,?,1,'deleted')",
  ).run(scope.chatId);
  const gap = reader.branch(5);
  expect(gap?.rows.map((r) => r.id)).toEqual([4, 5, 6]);
  expect(gap?.incomplete).toBe(true);
  expect(reader.branch(1)?.rows.map((r) => r.id)).toEqual([1, 2, 7]);
  expect(decisionReader(db, { ...scope, generation: 2 }, 8).branch(1)).toBeUndefined();
  expect(decisionReader(db, { ...scope, chatId: 'test:b' }, 8).branch(1)).toBeUndefined();
});

test('на четырнадцатой строке ветка неполна, но виден последний прямой ответ', () => {
  const db = open();
  message(db, 1);
  for (let i = 2; i <= 23; i++) {
    message(db, i);
    db.prepare("UPDATE messages SET reply_to_message_id='1' WHERE id=?").run(i);
  }
  expect(decisionReader(db, scope, 14).branch(1)?.incomplete).toBe(false);
  const wide = decisionReader(db, scope, 24).branch(1)!;
  expect(wide.incomplete).toBe(true);
  expect(wide.rows).toHaveLength(13);
  expect(wide.rows.at(-1)?.id).toBe(23);
});

test('поиск встречи в большой беседе соблюдает границу до вопроса и видимость до ограничения числа опор', () => {
  const db = open();
  message(db, 1, 'test:bot', 'assistant', 'Для встречи предлагаю северные ворота.');
  message(db, 2, 'test:a', 'user', 'Да, в семь.');
  db.prepare("UPDATE messages SET reply_to_message_id='1' WHERE id=2").run();
  db.prepare(
    `WITH RECURSIVE n(i) AS (VALUES(3) UNION ALL SELECT i+1 FROM n WHERE i<10002)
 INSERT INTO messages(id,chat_id,platform_message_id,user_id,author_name,role,text,timestamp)
 SELECT i,?,CAST(i AS TEXT),'test:x','Фон','user','Погода',? FROM n`,
  ).run(scope.chatId, now);
  for (let id = 10003; id < 10010; id++) message(db, id, 'test:b', 'user', 'Встреча на катке');
  db.prepare(
    "INSERT INTO personal_deletions(code,chat_id,generation,user_id,request_event,requested_at,confirmed_at,cutoff_id) VALUES('t',?,1,'test:b','request',?,?,10008)",
  ).run(scope.chatId, now, now);
  db.prepare(
    "INSERT INTO personal_hidden_messages SELECT id,'t',1 FROM messages WHERE id BETWEEN 10003 AND 10008",
  ).run();
  const rows = meetingEvidence(db, scope, 10009);
  expect(rows.incomplete).toBe(false);
  expect(rows.rows.map((r) => r.id)).toEqual([1, 2]);
  expect(meetingEvidence(db, scope, 10010).rows.map((r) => r.id)).toEqual([1, 2, 10009]);
});
