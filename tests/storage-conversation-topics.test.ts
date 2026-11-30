import { topicLifetime } from '../src/contracts/conversation-topic';
import Database from 'better-sqlite3';
import { afterAll, afterEach, expect, test, vi } from 'vitest';
import type { ConnectionScope } from '../src/contracts/index';
import type { TopicEdit, TopicReceipt } from '../src/contracts/conversation-topic';
import { migrate } from '../src/storage/migrate';
import { migrations } from '../src/storage/migrations/index';
import {
  applyTopicEdit,
  confirmTopicDelivery,
  linkTopicReply,
  topicChoices,
  topicDetails,
} from '../src/storage/conversation-topics';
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
  return db;
}
function message(db: Database.Database, n: number, user = 'test:m', role = 'user') {
  db.prepare(
    'INSERT INTO messages(id,chat_id,platform_message_id,user_id,author_name,role,text,timestamp) VALUES(?,?,?,?,?,?,?,?)',
  ).run(n, scope.chatId, String(n), user, 'Участник', role, 'Реплика ' + n, now);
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
    message(db, 3, 'test:other');
    linkTopicReply(db, scope, 3, '1');
    const forget = edit(next, { action: 'forget' });
    expect(applyTopicEdit(db, scope, 3, forget)).toBe('denied');
    message(db, 4, admin ? 'test:admin' : 'test:later');
    expect(applyTopicEdit(db, scope, 4, forget, admin)).toBe('forgotten');
    expect(topicChoices(db, scope, 4)).toEqual([]);
    expect(applyTopicEdit(db, scope, 1, create)).toBe('conflict');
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
  message(db, 3, 'test:other');
  linkTopicReply(db, scope, 3, '1');
  expect(applyTopicEdit(db, scope, 3, edit(r, { action: 'forget', evidence: [2] }))).toBe('denied');
  message(db, 4, 'test:other');
  expect(applyTopicEdit(db, scope, 4, edit(r, { action: 'forget', evidence: [3] }))).toBe('denied');
  message(db, 5, 'test:later');
  expect(applyTopicEdit(db, scope, 5, edit(r, { action: 'forget', evidence: [2] }))).toBe(
    'forgotten',
  );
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
