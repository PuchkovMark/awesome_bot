import { expect, test } from 'vitest';
import { lifecycleBackend } from '../src/storage/lifecycle-store';
import { hybridHistory } from '../src/storage/hybrid-history';
import { semanticHistoryStore } from '../src/storage/semantic-history-store';
import { openStorage } from '../src/storage/index';
import { scopeFor } from './helpers/connection-scope';
import { semanticFixture } from './helpers/semantic-history';
import Database from 'better-sqlite3';
import { removeSemanticHistorySchema, storageFixture } from './helpers/storage-fixture';
const vector = new Float32Array(384);
vector[0] = 1;
test('пачки, срок первой записи, редактирование, видимость и возобновление старого обхода', async () => {
  const files = storageFixture(),
    f = await semanticFixture(files.path);
  let storage = f.storage;
  try {
    for (let i = 0; i < 69; i++) await f.append('Старая реплика ' + i);
    f.store.prepare(f.scope);
    const old = f.store.take(f.scope, false)!;
    expect(old.rows).toHaveLength(32);
    for (let i = 0; i < 31; i++) await f.append('Свежая реплика ' + i);
    const next = f.store.take(f.scope, true)!;
    expect(next.rows[0]!.id).toBe(33);
    f.store.finish(
      f.scope,
      next,
      next.rows.map(() => vector),
    );
    const changed = await f.append('Свежая реплика последняя');
    const fresh = f.store.take(f.scope, true)!;
    expect(fresh.rows.at(-1)!.id).toBe(changed);
    const life = lifecycleBackend(storage);
    life.transaction(f.scope, (db) =>
      db.prepare('UPDATE messages SET text=? WHERE id=?').run('Исправлено', changed),
    );
    f.store.finish(
      f.scope,
      fresh,
      fresh.rows.map(() => vector),
    );
    f.store.release(f.scope, old);
    await storage.close();
    storage = await openStorage(files.path);
    const scope = scopeFor(storage, 'test:room'),
      store = semanticHistoryStore(storage),
      backend = lifecycleBackend(storage);
    store.prepare(scope, true);
    let batch;
    while ((batch = store.take(scope, false, Date.now() + 61000)))
      store.finish(
        scope,
        batch,
        batch.rows.map(() => vector),
      );
    const indexed = () =>
      backend.transaction(scope, (db) =>
        db
          .prepare('SELECT count(*) FROM semantic_history_items WHERE vector IS NOT NULL')
          .pluck()
          .get(),
      );
    expect(indexed()).toBe(101);
    const append = (id: string, text: string, replyToMessageId?: string) =>
      storage.messages.append(scope, {
        chatId: scope.chatId,
        userId: 'test:user',
        authorName: 'Саша',
        messageId: id,
        text,
        timestamp: 300,
        role: 'user',
        ...(replyToMessageId && { replyToMessageId }),
      });
    const later = await append('later', 'Фонарь синий');
    await append('reply', 'Подтверждаю', 'later');
    const firstQueued = backend.transaction(scope, (db) =>
      db
        .prepare('SELECT queued_at FROM semantic_history_items WHERE message_id=?')
        .pluck()
        .get(later.id),
    ) as number;
    expect(store.take(scope, true, firstQueued + 59999)).toBeNull();
    const due = store.take(scope, true, firstQueued + 60000)!;
    expect(due.rows[0]!.id).toBe(later.id);
    const q = { kind: 'search' as const, cutoffId: 999, query: 'Фонарь синий', limit: 5 };
    const result = hybridHistory(storage, scope, q);
    expect(result.hits[0]!.replies[0]?.text).toBe('Подтверждаю');
    expect(result.coverage).toBe('unavailable');
    backend.transaction(scope, (db) =>
      db.prepare("UPDATE messages SET text='Отмена' WHERE platform_message_id='reply'").run(),
    );
    expect(result.current()).toBe(false);
    store.finish(
      scope,
      due,
      due.rows.map(() => vector),
    );
    backend.transaction(scope, (db) => {
      db.prepare(
        "INSERT INTO personal_deletions(code,chat_id,generation,user_id,request_event,requested_at) VALUES ('x',?,?,'test:user','hide',0)",
      ).run(scope.chatId, scope.generation);
      db.prepare("INSERT INTO personal_hidden_messages VALUES (?,'x',1)").run(later.id);
    });
    expect(hybridHistory(storage, scope, q).found).toBe(0);
    expect(indexed()).toBe(101);
    backend.transaction(scope, (db) =>
      db.prepare('DELETE FROM personal_hidden_messages WHERE message_id=?').run(later.id),
    );
    store.prepare(scope, true);
    expect(store.take(scope, false)!.rows.map((r) => r.id)).toContain(later.id);
    backend.transaction(scope, (db) => db.prepare('DELETE FROM messages WHERE id=1').run());
    expect(indexed()).toBe(100);
  } finally {
    await storage.close();
    files.cleanup();
  }
});
test('гибрид применяет автора, дату и границу исходного вопроса перед ранжированием и чтением ответов', async () => {
  const f = await semanticFixture();
  try {
    const first = await f.append('Ледокол Шмель');
    await f.append('Да', '1');
    const last = await f.append('Нет', '1');
    const cutoffId = await f.append('Ледокол Шмель');
    await f.append('Ледокол Шмель');
    for (const chat of ['test:neighbor', 'test:private'] as const) {
      const other = scopeFor(f.storage, chat);
      await f.storage.messages.append(other, {
        chatId: chat,
        userId: 'test:user',
        authorName: 'x',
        role: 'user',
        text: 'Ледокол Шмель',
        messageId: '1',
        timestamp: 1,
      });
    }
    const life = lifecycleBackend(f.storage);
    life.transaction(f.scope, (db) =>
      db.prepare("UPDATE messages SET user_id='test:other' WHERE id=?").run(last),
    );
    const q = {
      kind: 'search' as const,
      cutoffId,
      limit: 40,
      from: 1,
      to: 3,
      query: 'Ледокол Шмель',
    };
    expect(hybridHistory(f.storage, f.scope, q).hits).toMatchObject([
      { message: { id: first }, replies: [{ text: 'Да' }] },
    ]);
    expect(
      hybridHistory(f.storage, f.scope, { ...q, to: 4, author: 'test:user' }).hits[0]!.replyCount,
    ).toBe(1);
    expect(hybridHistory(f.storage, f.scope, { ...q, from: 2 }).found).toBe(0);
  } finally {
    await f.storage.close();
  }
});

test('миграция с версии 071 сохраняет журнал и ставит старую реплику в обработку один раз', async () => {
  const files = storageFixture(),
    f = await semanticFixture(files.path);
  let storage = f.storage;
  try {
    const id = await f.append('Первая запись до обновления');
    await storage.close();
    const old = new Database(files.path);
    try {
      removeSemanticHistorySchema(old);
      expect(old.prepare('SELECT max(version) FROM schema_migrations').pluck().get()).toBe(71);
    } finally {
      old.close();
    }
    storage = await openStorage(files.path);
    const scope = scopeFor(storage, 'test:room'),
      store = semanticHistoryStore(storage);
    expect(
      storage.contextMessages.history(scope, {
        query: 'Первая запись',
        kind: 'search',
        limit: 1,
        cutoffId: 999,
      }).rows[0]?.id,
    ).toBe(id);
    store.prepare(scope, true);
    const batch = store.take(scope, false)!;
    expect(batch.rows.map((row) => row.id)).toEqual([id]);
    store.finish(scope, batch, [vector]);
    store.prepare(scope, true);
    expect(store.take(scope, true)).toBeNull();
  } finally {
    await storage.close();
    files.cleanup();
  }
});
