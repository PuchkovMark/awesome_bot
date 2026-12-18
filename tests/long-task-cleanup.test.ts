import Database from 'better-sqlite3';
import { expect, test } from 'vitest';
import { openStorage } from '../src/storage/index';
import { queueBackend } from '../src/storage/queue-registry';
import { queueConfig } from '../src/core/chat-queue/validation';
import { reconcileRestoredWork } from '../src/storage/restore-work';
import { documentRequestStore } from '../src/storage/document-request-store';
import { longTaskStore } from '../src/storage/long-task-store';
import { scopeFor } from './helpers/connection-scope';
import { storageFixture } from './helpers/storage-fixture';
import { queueMessage } from './helpers/chat-queue';

test('восстановление старой копии не возвращает черновик и не перезапускает уже доставленную работу', async () => {
  const f = storageFixture();
  const storage = await openStorage(f.path);
  const db = new Database(f.path);
  const scope = scopeFor(storage, 'vk:a'),
    queue = queueBackend(storage);
  queue.acquire('active', 30000, 10000);
  try {
    queue.admit('active', scope, queueMessage('vk:a', '1'), () => true, queueConfig());
    const work = queue.take('active')!;
    const store = longTaskStore(storage, scope, work.id);
    store.create({ title: 'Работа', stages: ['Исходные данные', 'Сверка'] }, [], 1, 1, 6);
    store.beginPlan(1, 'plan', 6, false);
    store.receipt(1, 'plan', { status: 'confirmed', messageId: '2', version: 1 });
    store.save(1, 'Рабочий материал', [], 1);
    expect(queue.resumeLongTask('active', work)).toBe(true);
    const staged = new Database(db.serialize());
    try {
      expect(staged.prepare('SELECT body FROM long_task_sections').pluck().get()).toBe(
        'Рабочий материал',
      );
      const next = queue.take('active')!;
      expect(store.save(2, 'Сверено', [], 1)?.state).toBe('ready');
      queue.finish('active', next, 'completed');
      const file = documentRequestStore(storage, scope, work.id);
      expect(
        file.beginAnswer(work.messageId, 'answer:' + 'b'.repeat(64), {
          sourceIds: [work.messageId],
          longTask: true,
        }),
      ).toBe(true);
      file.result('Готовая работа.', [{ name: 'document.txt', bytes: Buffer.from('Сверено') }]);
      expect(store.deferUpload()).toBe('scheduled');
      store.settle('retry');
      const delayed = new Database(db.serialize());
      try {
        expect(delayed.prepare('SELECT count(*) FROM document_request_files').pluck().get()).toBe(
          1,
        );
        store.settle('sent');
        delayed.transaction(() => reconcileRestoredWork(delayed, db, Date.now()))();
        expect(delayed.prepare('SELECT count(*) FROM document_request_files').pluck().get()).toBe(
          0,
        );
        expect(delayed.prepare('SELECT count(*) FROM long_tasks').pluck().get()).toBe(0);
        expect(
          delayed.prepare('SELECT state FROM queue_jobs WHERE id=?').pluck().get(work.id),
        ).toBe('terminal');
      } finally {
        delayed.close();
      }
      staged.transaction(() => reconcileRestoredWork(staged, db, Date.now()))();
      for (const table of ['long_task_sections', 'long_task_sources', 'long_tasks'])
        expect(
          staged
            .prepare('SELECT count(*) FROM ' + table)
            .pluck()
            .get(),
        ).toBe(0);
      expect(
        staged.prepare('SELECT state,outcome FROM queue_jobs WHERE id=?').get(work.id),
      ).toEqual({ state: 'terminal', outcome: 'interrupted' });
      expect(staged.pragma('foreign_key_check')).toEqual([]);
      expect(staged.prepare('SELECT count(*) FROM messages').pluck().get()).toBe(1);
    } finally {
      staged.close();
    }
  } finally {
    queue.release('active');
    db.close();
    await storage.close();
    f.cleanup();
  }
});
