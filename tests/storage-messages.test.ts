import { asyncStore } from '../src/storage/legacy-types';
import { afterEach, expect, test } from 'vitest';
import type { MessageInput } from '../src/storage/types';
import { openConnection, type Connection } from '../src/storage/connection';
import { migrate } from '../src/storage/migrate';
import { createMessageStore } from '../src/storage/messages';
import { storageFixture } from './helpers/storage-fixture';

const connections: Connection[] = [];
afterEach(() => {
  for (const connection of connections.splice(0)) connection.close();
});
async function setup(path = ':memory:') {
  const connection = await openConnection(path, migrate);
  connections.push(connection);
  return { connection, store: asyncStore(createMessageStore(connection)) };
}
const base: MessageInput = {
  chatId: 'test-a:chat',
  messageId: '1',
  userId: 'test-a:user',
  authorName: 'Имя',
  role: 'user',
  text: 'Кот 🐈\nновая строка',
  timestamp: 10,
};
test('запись до настроек, обе роли, reply и буквальный SQL-текст', async () => {
  const { store, connection } = await setup();
  const first = await store.append(base);
  const part1: MessageInput = {
    ...base,
    messageId: '2',
    userId: 'test-a:bot',
    role: 'assistant',
    text: "'; DROP TABLE chats; --",
    replyToMessageId: 'missing',
  };
  const part2: MessageInput = { ...part1, messageId: '3', text: '' };
  await store.append(part1);
  await store.append(part2);
  expect(await store.list(base.chatId, { limit: 10 })).toMatchObject([base, part1, part2]);
  expect(first.status).toBe('inserted');
  expect(connection.run((db) => db.prepare('SELECT * FROM chats').all())).toEqual([]);
});
test('дубликат с изменённым текстом не меняет журнал и FTS', async () => {
  const { store, connection } = await setup();
  const first = await store.append(base);
  expect(await store.append({ ...base, text: 'секретныйдубликат' })).toEqual({
    status: 'duplicate',
    id: first.id,
  });
  expect(await store.list(base.chatId, { limit: 10 })).toEqual([
    { ...base, attachmentCount: null, id: first.id, purpose: 'conversation' },
  ]);
  connection.run((db) => {
    expect(
      db
        .prepare('SELECT rowid FROM messages_fts WHERE messages_fts MATCH ?')
        .all('секретныйдубликат'),
    ).toEqual([]);
    expect(
      db.prepare('SELECT rowid FROM messages_fts WHERE messages_fts MATCH ?').all('Кот'),
    ).toHaveLength(1);
  });
});
test('изолированы чаты и платформы даже при одинаковых локальных id', async () => {
  const { store } = await setup();
  for (const chatId of ['test-a:chat', 'test-a:other', 'test-b:chat'] as const) {
    const platform = chatId.split(':')[0];
    expect(
      (await store.append({ ...base, chatId, userId: `${platform}:user`, text: chatId })).status,
    ).toBe('inserted');
    expect(await store.list(chatId, { limit: 10 })).toMatchObject([{ chatId, text: chatId }]);
  }
  expect(await store.list('test-b:missing', { limit: 10 })).toEqual([]);
});
test('последнее окно, время важнее вставки, равные времена и полуоткрытые границы', async () => {
  const { store } = await setup();
  for (const [messageId, time] of [
    ['late', 30],
    ['early', 10],
    ['same1', 20],
    ['same2', 20],
  ] as const) {
    await store.append({ ...base, messageId, timestamp: time });
  }
  const ids = async (query: Parameters<typeof store.list>[1]) =>
    (await store.list(base.chatId, query)).map((row) => row.messageId);
  expect(await ids({ limit: 2 })).toEqual(['same2', 'late']);
  expect(await ids({ limit: 10, from: 20, to: 30 })).toEqual(['same1', 'same2']);
  expect(await ids({ limit: 10, to: 20 })).toEqual(['early']);
  expect(await ids({ limit: 10, from: 30 })).toEqual(['late']);
});
test('файловая БД сохраняет записи и распознаёт повтор после открытия', async () => {
  const fixture = storageFixture();
  try {
    const first = await setup(fixture.path);
    const result = await first.store.append(base);
    first.connection.close();
    const second = await setup(fixture.path);
    expect(await second.store.append(base)).toEqual({ status: 'duplicate', id: result.id });
    expect(await second.store.list(base.chatId, { limit: 1 })).toMatchObject([base]);
    second.connection.close();
  } finally {
    fixture.cleanup();
  }
});

test('источник голосового переживает перезапуск и удаляется вместе с сообщением', async () => {
  const file = storageFixture();
  try {
    const first = await setup(file.path);
    first.connection.run((db) =>
      db
        .prepare(
          "INSERT INTO chat_connections(chat_id,generation,revision,state) VALUES(?,1,0,'active')",
        )
        .run(base.chatId),
    );
    const message = {
      ...base,
      text: 'Подпись',
      attachmentCount: 1,
      voiceRecording: { reference: '42:5', transcript: { state: 'ready', text: 'Устный вопрос' } },
    } as const;
    const result = await first.store.append(message);
    first.connection.close();
    const reopened = await setup(file.path);
    expect(
      await reopened.store.append({
        ...message,
        voiceRecording: { transcript: { state: 'pending' } },
      }),
    ).toEqual({ status: 'duplicate', id: result.id });
    reopened.connection.run((db) => {
      const select = db.prepare('SELECT * FROM message_voice_recordings WHERE message_id=?');
      expect(select.get(result.id)).toMatchObject({
        position: 0,
        state: 'legacy',
        message_id: result.id,
        chat_id: base.chatId,
        generation: 1,
        reference: '42:5',
        transcript_state: 'ready',
        transcript_text: 'Устный вопрос',
        recognition: null,
      });
      db.prepare('DELETE FROM messages WHERE id=?').run(result.id);
      expect(select.get(result.id)).toBeUndefined();
    });
    reopened.connection.close();
  } finally {
    file.cleanup();
  }
});

test('дескрипторы фото сохраняются с вопросом, переживают перезапуск и удаляются с источником', async () => {
  const file = storageFixture();
  const other = 'test-a:other';
  try {
    const first = await setup(file.path);
    first.connection.run((db) => {
      const connect = db.prepare(
        "INSERT INTO chat_connections (chat_id,generation,revision,state) VALUES(?,?,0,'active')",
      );
      connect.run(base.chatId, 1);
      connect.run(other, 2);
    });
    const message = {
      ...base,
      attachmentCount: 3,
      photoReferences: ['73:5', '73:6'],
      replyToMessageId: 'earlier',
      replyHasPhoto: true as const,
    };
    const one = await first.store.append(message);
    await first.store.append({ ...message, chatId: other, photoReferences: ['88:123'] });
    first.connection.close();
    const second = await setup(file.path);
    expect(await second.store.append({ ...message, photoReferences: ['73:9'] })).toEqual({
      status: 'duplicate',
      id: one.id,
    });
    second.connection.run((db) => {
      const rows = db.prepare(
        'SELECT message_id,chat_id,generation,photo_references,reply_has_photo FROM message_photos ORDER BY message_id',
      );
      expect(rows.all()).toEqual([
        {
          message_id: one.id,
          chat_id: base.chatId,
          generation: 1,
          photo_references: '["73:5","73:6"]',
          reply_has_photo: 1,
        },
        {
          message_id: one.id + 1,
          chat_id: other,
          generation: 2,
          photo_references: '["88:123"]',
          reply_has_photo: 1,
        },
      ]);
      db.prepare('DELETE FROM messages WHERE id=?').run(one.id);
      expect(rows.all()).toMatchObject([{ chat_id: other }]);
    });
    second.connection.close();
  } finally {
    file.cleanup();
  }
});
for (const patch of [
  { chatId: ':bad' },
  { userId: 'test-b:user' },
  { messageId: '' },
  { role: 'system' },
  { timestamp: NaN },
  { timestamp: -1 },
  { text: null },
  { authorName: 1 },
  { replyToMessageId: '' },
]) {
  test(`некорректная запись ${JSON.stringify(patch)}`, async () => {
    const { store } = await setup();
    await expect(store.append({ ...base, ...patch } as MessageInput)).rejects.toMatchObject({
      code: 'invalid_input',
    });
  });
}
for (const query of [
  {},
  { limit: 0 },
  { limit: -1 },
  { limit: 1.5 },
  { limit: Infinity },
  { limit: 1, from: 20, to: 10 },
  { limit: 1, from: 10, to: 10 },
  { limit: 1, from: -1 },
]) {
  test(`некорректная выборка ${JSON.stringify(query)}`, async () => {
    const { store } = await setup();
    await expect(store.list(base.chatId, query as { limit: number })).rejects.toMatchObject({
      code: 'invalid_input',
    });
  });
}
test('нарушение другого ограничения не маскируется как duplicate', async () => {
  const { store, connection } = await setup();
  connection.run((db) =>
    db.exec(
      "CREATE TRIGGER deny_message BEFORE INSERT ON messages BEGIN SELECT RAISE(ABORT, 'SECRET'); END",
    ),
  );
  await expect(store.append(base)).rejects.toMatchObject({
    code: 'operation_failed',
    message: 'Storage: operation_failed',
  });
});
