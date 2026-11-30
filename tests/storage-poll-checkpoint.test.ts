import Database from 'better-sqlite3';
import { expect, test } from 'vitest';
import { createChatQueue } from '../src/core/index';
import { openStorage } from '../src/storage/index';
import { migrate } from '../src/storage/migrate';
import { migrations } from '../src/storage/migrations/index';
import { queueBackend } from '../src/storage/queue-registry';
import { scopeFor } from './helpers/connection-scope';
import { storageFixture } from './helpers/storage-fixture';

test('после миграции и двух запусков читается позиция последней принятой страницы', async () => {
  const files = storageFixture();
  const legacy = new Database(files.path);
  migrate(legacy, migrations.slice(0, 66));
  legacy.exec(`INSERT INTO chat_connections(chat_id,generation,revision,state,established) VALUES
    ('vk:2000000001',1,0,'active',1),('vk:2000000002',2,4,'uncertain',1),
    ('vk:2000000003',3,0,'uncertain',0),('other:2000000001',4,0,'active',1)`);
  legacy.close();
  const reader = new Database(files.path, { readonly: true });
  const accepted = '00000000000009007199254740993';
  try {
    for (const previous of [null, accepted, accepted]) {
      const storage = await openStorage(files.path);
      const queue = createChatQueue({
        platform: 'vk',
        storage,
        tracing: { messageRetentionDays: 30 },
        handler: async () => 'completed',
      });
      try {
        expect(() => queue.pollCheckpoint('73')).toThrow('stopped');
        await queue.start();
        const cursor = queue.pollCheckpoint('73');
        expect(cursor.position).toBe(previous);
        if (previous === null) cursor.acceptPage(accepted);
        expect(
          reader.prepare('SELECT chat_id FROM connection_poll_gaps ORDER BY chat_id').pluck().all(),
        ).toEqual(['vk:2000000001', 'vk:2000000002']);
      } finally {
        await queue.stop();
        await storage.close();
      }
    }
  } finally {
    reader.close();
    files.cleanup();
  }
});

test('потеря аренды запрещает поздние запись и сообщение о разрыве даже с прежнего соединения', async () => {
  const files = storageFixture();
  const old = await openStorage(files.path);
  const next = await openStorage(files.path);
  const db = new Database(files.path);
  try {
    const first = queueBackend(old),
      second = queueBackend(next);
    first.acquire('first', 30_000, 1_000);
    const stale = first.pollCheckpoint('first', 'vk', '73');
    stale.acceptPage('10');
    db.exec('UPDATE queue_lease SET expires_at=0');
    expect(() => stale.acceptPage('11')).toThrow('queue_lost_ownership');
    second.acquire('second', 30_000, 1_000);
    const cursor = second.pollCheckpoint('second', 'vk', '73');
    expect(cursor.position).toBe('10');
    cursor.acceptPage('12');
    expect(() => stale.position).toThrow('queue_lost_ownership');
    expect(() => stale.recordGap()).toThrow('queue_lost_ownership');
    expect(cursor.position).toBe('12');
  } finally {
    db.close();
    await old.close();
    await next.close();
    files.cleanup();
  }
});

test('смена сообщества отзывает прежнего читателя, независимая платформа сохраняет позицию', async () => {
  const storage = await openStorage(':memory:');
  try {
    const queue = queueBackend(storage);
    queue.acquire('runner', 30_000, 1_000);
    const first = queue.pollCheckpoint('runner', 'vk', '73');
    first.acceptPage('90');
    const peer = queue.pollCheckpoint('runner', 'vk', '73');
    const other = queue.pollCheckpoint('runner', 'other', '73');
    other.acceptPage('090');
    first.acceptPage('91');
    expect(() => peer.acceptPage('89')).toThrow('stale_scope');
    const changed = queue.pollCheckpoint('runner', 'vk', '74');
    expect(changed.position).toBeNull();
    changed.acceptPage('1');
    expect(() => first.acceptPage('92')).toThrow('stale_scope');
    expect(queue.pollCheckpoint('runner', 'vk', '73').position).toBeNull();
    expect(() => first.recordGap()).toThrow('stale_scope');
    expect(other.position).toBe('090');
  } finally {
    await storage.close();
  }
});

test('расхождение позиции и отметки разрыва откатываются вместе, повтор сохраняет одну метку на поколение', async () => {
  const files = storageFixture();
  const storage = await openStorage(files.path);
  const db = new Database(files.path);
  db.pragma('foreign_keys=ON');
  try {
    const queue = queueBackend(storage);
    queue.acquire('runner', 30_000, 1_000);
    const cursor = queue.pollCheckpoint('runner', 'vk', '73');
    cursor.acceptPage('82');
    const scope = scopeFor(storage, 'vk:2000000001');
    db.exec(`CREATE TRIGGER break_gap BEFORE UPDATE OF position ON poll_checkpoints
      WHEN NEW.position IS NULL BEGIN SELECT raise(ABORT, 'rollback'); END`);
    expect(() => cursor.recordGap()).toThrow('operation_failed');
    expect(cursor.position).toBe('82');
    expect(db.prepare('SELECT count(*) FROM connection_poll_gaps').pluck().get()).toBe(0);
    db.exec('DROP TRIGGER break_gap');
    cursor.recordGap();
    cursor.recordGap();
    cursor.acceptPage('99');
    expect(db.prepare('SELECT * FROM connection_poll_gaps').all()).toEqual([
      { chat_id: scope.chatId, generation: scope.generation },
    ]);
    db.prepare('DELETE FROM chat_connections WHERE chat_id=?').run(scope.chatId);
    expect(db.prepare('SELECT count(*) FROM connection_poll_gaps').pluck().get()).toBe(0);
  } finally {
    db.close();
    await storage.close();
    files.cleanup();
  }
});
