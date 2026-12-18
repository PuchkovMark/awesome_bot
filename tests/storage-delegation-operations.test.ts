import Database from 'better-sqlite3';
import { test, expect } from 'vitest';
import { openStorage } from '../src/storage/index';
import { queueBackend } from '../src/storage/queue-registry';
import {
  delegationOperationsStore,
  restoreDelegationOperations,
} from '../src/storage/delegation-operations';
import { queueConfig } from '../src/core/chat-queue/validation';
import { scopeFor } from './helpers/connection-scope';
import { storageFixture } from './helpers/storage-fixture';
import { queueMessage } from './helpers/chat-queue';

test('неизвестный исход и квитанция не допускают второго списания после восстановления', async () => {
  const files = storageFixture();
  const storage = await openStorage(files.path);
  const db = new Database(files.path);
  let old: Database.Database | undefined;
  try {
    const scope = scopeFor(storage, 'vk:delegation');
    await storage.chats.create(scope, { enabled: true, responseMode: 'normal', createdAt: 0 });
    const backend = queueBackend(storage);
    backend.acquire('fixture', 30000, 1000);
    backend.admitRouted(
      'fixture',
      scope,
      queueMessage(scope.chatId, 'event'),
      () => ({
        reason: 'mention',
        route: { kind: 'mention', mode: 'normal', isGroupChat: true },
      }),
      queueConfig({}),
    );
    const work = backend.take('fixture')!;
    old = new Database(db.serialize());
    const reserve = delegationOperationsStore(storage, scope, work.id, work.messageId);
    expect(
      delegationOperationsStore(storage, scope, work.id, work.messageId + 1)('serper', 'abc'),
    ).toBeUndefined();
    expect(reserve('serper', 'неизвестный исход')).toBeTypeOf('function');
    const settle = reserve('tavily', 'ответ');
    expect(settle?.(1)).toBe(true);
    expect(settle?.(2)).toBe(false);
    const restarted = delegationOperationsStore(storage, scope, work.id, work.messageId);
    expect(restarted('serper', 'неизвестный исход')).toBeUndefined();
    expect(restarted('tavily', 'ответ')).toBeUndefined();
    restoreDelegationOperations(old, db);
    restoreDelegationOperations(old, db);
    expect(
      old.prepare('SELECT credits FROM delegation_operations ORDER BY provider').pluck().all(),
    ).toEqual([null, 1]);
    expect(JSON.stringify(old.prepare('SELECT * FROM delegation_operations').all())).not.toContain(
      'ответ',
    );
    old.pragma('foreign_keys=ON');
    old.prepare('DELETE FROM queue_jobs WHERE id=?').run(work.id);
    expect(old.prepare('SELECT count(*) FROM delegation_operations').pluck().get()).toBe(0);
  } finally {
    old?.close();
    db.close();
    await storage.close();
    files.cleanup();
  }
});
