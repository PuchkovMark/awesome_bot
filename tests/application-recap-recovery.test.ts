import { expect, test, vi } from 'vitest';
import Database from 'better-sqlite3';
import { scopeFor } from './helpers/connection-scope';
import { storageFixture } from './helpers/storage-fixture';
import { openStorage } from '../src/storage/index';
import { recapRecoveryStore, type RecoveryBatch } from '../src/storage/recap-recovery-store';
import { lifecycleBackend } from '../src/storage/lifecycle-store';
import { readRecapRecovery, startRecapRecovery } from '../src/app/recap-recovery-cli';
import { recapRecoveryWorker } from '../src/app/recap-recovery';
import type { VerifyRecapMessages } from '../src/contracts/recap-recovery';
import { restrictPreviousSources } from '../src/storage/connection-recovery';

test('две постановки, смена границы, продолжение и повторная проверка законченного дня', async () => {
  const files = storageFixture(),
    storage = await openStorage(files.path),
    sql = new Database(files.path);
  const abort = new AbortController();
  let running: Promise<void> | undefined;
  try {
    const chat = 'vk:2000000005',
      date = '2026-11-28';
    const initial = scopeFor(storage, chat),
      generation = initial.generation;
    await storage.chats.create(initial, { enabled: true, responseMode: 'normal', createdAt: 0 });
    const timestamp = Date.UTC(2026, 10, 28, 12);
    for (let i = 1; i <= 102; i++)
      await storage.messages.append(initial, {
        chatId: chat,
        messageId: String(i),
        userId: 'vk:73',
        role: 'user',
        authorName: 'Имя',
        isGroupChat: true,
        text: 'Обсудили поездку',
        timestamp,
      });
    sql
      .prepare('INSERT INTO connection_source_boundaries VALUES (?,?,0,102,0,102,0)')
      .run(chat, generation);
    const store = recapRecoveryStore(storage),
      life = lifecycleBackend(storage);
    const start = () => startRecapRecovery(files.path, chat, generation, date, date);
    await Promise.all([start(), start()]);
    const old = store.batch(life.current(chat, true))!;
    expect(old.rows).toHaveLength(100);
    sql.transaction(() =>
      restrictPreviousSources(sql, { chatId: chat, generation, revision: 1, controlRevision: 0 }),
    )();
    expect(() => store.finish(old, [], () => true)).toThrow();
    let calls = 0;
    const verify: VerifyRecapMessages = async (_chat, rows, current) => {
      expect(current()).toBe(true);
      calls++;
      return rows.map((r) =>
        r.platformId === '2'
          ? { id: r.id, outcome: 'missing' }
          : { id: r.id, outcome: 'confirmed', editedText: null },
      );
    };
    const worker = recapRecoveryWorker(storage, verify, () => true, abort.signal);
    running = worker.run();
    await vi.waitFor(() =>
      expect(readRecapRecovery(files.path, chat, generation, date, date)?.[0]).toMatchObject({
        available: 101,
        state: 'checked',
        excluded: { missing: 1 },
      }),
    );
    expect(calls).toBe(2);
    worker.change(chat, '3', true);
    await vi.waitFor(
      () =>
        expect(readRecapRecovery(files.path, chat, generation, date, date)?.[0]).toMatchObject({
          available: 100,
          excluded: { missing: 1, deleted: 1 },
          state: 'checked',
        }),
      { timeout: 4000 },
    );
    await start();
    expect(readRecapRecovery(files.path, chat, generation, date, date)?.[0]?.state).toBe('pending');
  } finally {
    abort.abort();
    await running;
    sql.close();
    await storage.close();
    files.cleanup();
  }
});

test('сохранённая порция переживает остановку, отказ одного дня не задерживает другой, выключение отзывает ответ', async () => {
  const files = storageFixture();
  const sql = new Database(files.path);
  let storage = await openStorage(files.path);
  const chat = 'vk:2000000005',
    first = '2026-11-27',
    last = '2026-11-28';
  const confirmed = (batch: RecoveryBatch) =>
    batch.rows.map(({ id }) => ({ id, outcome: 'confirmed' as const, editedText: null }));
  try {
    const initial = scopeFor(storage, chat);
    await storage.chats.create(initial, { enabled: true, responseMode: 'normal', createdAt: 0 });
    sql.transaction(() => {
      const insert = sql.prepare(
        "INSERT INTO messages(chat_id,platform_message_id,user_id,author_name,role,text,timestamp) VALUES(?,?,'vk:73','Ира','user','Обсуждали встречу',?)",
      );
      for (let i = 1; i <= 102; i++) {
        insert.run(chat, String(i), Date.UTC(2026, 10, i <= 101 ? 27 : 28, 12) + i);
      }
      sql
        .prepare('INSERT INTO connection_source_boundaries VALUES (?,?,0,102,0,102,0)')
        .run(chat, initial.generation);
    })();
    await startRecapRecovery(files.path, chat, initial.generation, first, last);
    let scope = lifecycleBackend(storage).current(chat, true);
    let store = recapRecoveryStore(storage);
    const page = store.batch(scope)!;
    expect(page.rows).toHaveLength(100);
    expect(store.finish(page, confirmed(page), () => false)).toBe(false);
    expect(store.finish(page, confirmed(page), () => true)).toBe(true);

    await storage.close();
    storage = await openStorage(files.path);
    scope = lifecycleBackend(storage).current(chat, true);
    store = recapRecoveryStore(storage);
    const tail = store.batch(scope)!;
    expect(tail.rows.map((row) => row.platformId)).toEqual(['101']);
    store.finish(tail, undefined, () => true);
    const next = store.batch(scope)!;
    expect(next.rows.map((row) => row.platformId)).toEqual(['102']);
    await storage.chats.update(scope, { enabled: false });
    expect(store.finish(next, confirmed(next), () => true)).toBe(false);
    expect(store.batch(scope)).toBeUndefined();
    await storage.chats.update(scope, { enabled: true });
    expect(store.finish(next, confirmed(next), () => true)).toBe(false);
    const fresh = store.batch(scope)!;
    expect(store.finish(fresh, confirmed(fresh), () => true)).toBe(true);
    expect(readRecapRecovery(files.path, chat, scope.generation, first, last)).toMatchObject([
      { state: 'retry', available: 100, excluded: { unverified: 1 } },
      { state: 'checked', available: 1, excluded: {} },
    ]);
  } finally {
    await storage.close();
    sql.close();
    files.cleanup();
  }
});
