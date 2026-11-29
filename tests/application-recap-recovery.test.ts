import { expect, test, vi } from 'vitest';
import Database from 'better-sqlite3';
import { scopeFor } from './helpers/connection-scope';
import { storageFixture } from './helpers/storage-fixture';
import { openStorage } from '../src/storage/index';
import { recapRecoveryStore } from '../src/storage/recap-recovery-store';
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
