import { expect, test } from 'vitest';
import { openStorage } from '../src/storage/index';
import { queueBackend } from '../src/storage/queue-registry';
import { lifecycleBackend } from '../src/storage/lifecycle-store';
import { longTaskStore } from '../src/storage/long-task-store';
import { tokenBudgetStore } from '../src/storage/token-budget-store';
import { queueConfig } from '../src/core/chat-queue/validation';
import { scopeFor } from './helpers/connection-scope';
import { storageFixture } from './helpers/storage-fixture';
import { queueMessage } from './helpers/chat-queue';

const plan = { title: 'Перечень', stages: ['Позиции', 'Итого'] };
test.each(['успех', 'другой шаг', 'помощник', 'нет исхода', 'поздний расход'])(
  'ошибка вызова без расхода и подтверждение следующей попытки — %s',
  async (mode) => {
    const storage = await openStorage(':memory:');
    const scope = scopeFor(storage, 'vk:budget');
    await storage.chats.create(scope, { enabled: true, responseMode: 'normal', createdAt: 0 });
    const backend = queueBackend(storage);
    backend.acquire('meter', 30000, 10000);
    try {
      backend.admitRouted(
        'meter',
        scope,
        queueMessage(scope.chatId, 'first'),
        () => ({
          reason: 'mention',
          route: { kind: 'mention', mode: 'normal', isGroupChat: true },
        }),
        queueConfig(),
      );
      const root = backend.take('meter')!;
      const task = longTaskStore(storage, scope, root.id);
      task.create(plan, [], 1, 1, 6);
      task.beginPlan(1, 'first', 6, false);
      task.receipt(1, 'first', { status: 'confirmed', messageId: '77', version: 1 });
      backend.resumeLongTask('meter', root);
      const work = backend.take('meter')!;
      const request = (attempt: number) => {
        const permit = backend.admitModelAttempt(
          'meter',
          work,
          undefined,
          () => true,
          Date.now,
          [],
          undefined,
          {
            key: 'job:' + work.id + ':' + attempt,
            purpose: 'direct',
            input: 400,
            output: 600,
          },
        );
        if (typeof permit !== 'object') throw Error('ожидался допуск');
        return permit;
      };
      const a = request(1);
      a.sent?.({ executor: 'main', step: 3 });
      if (mode !== 'нет исхода') {
        a.failed?.();
        a.failed?.();
      }
      expect(task.read()?.pendingCalls).toBe(1);
      const b = request(2);
      b.sent?.(
        mode === 'помощник'
          ? { executor: 'subagent', branch: 1, step: 3 }
          : { executor: 'main', step: mode === 'другой шаг' ? 4 : 3 },
      );
      b.recordUsage({ input: 90, output: 10 });
      expect(tokenBudgetStore(storage).read(scope, true, Date.now()).total).toMatchObject({
        confirmed: 100n,
        reserved: 1000n,
        incompleteAttempts: 1,
      });
      if (mode === 'поздний расход') {
        const c = request(3);
        c.sent?.({ executor: 'main', step: 4 });
        a.recordUsage({ input: 12, output: 5 });
        expect(task.read()?.pendingCalls).toBe(1);
        c.recordUsage({ input: 6, output: 2 });
      }
      const done = mode === 'успех' || mode === 'поздний расход';
      expect(task.read()?.pendingCalls).toBe(done ? 0 : 1);
      expect(!!task.save(1, 'Первый раздел', [], 1)).toBe(done);
    } finally {
      backend.release('meter');
      await storage.close();
    }
  },
);
test('два длинных обращения уступают друг другу и короткому вопросу, пауза свободна для новых обращений', async () => {
  const storage = await openStorage(':memory:');
  const scope = scopeFor(storage, 'vk:a'),
    backend = queueBackend(storage);
  backend.acquire('test', 30000, 10000);
  const add = (id: string) =>
    backend.admit(
      'test',
      scope,
      queueMessage('vk:a', id),
      () => true,
      queueConfig({ maxQueuedPerChat: 3 }),
    );
  try {
    add('1');
    add('2');
    add('3');
    const begin = () => {
      const work = backend.take('test')!;
      expect(work.longTurn).toBeUndefined();
      const store = longTaskStore(storage, scope, work.id);
      expect(store.create(plan, [], 1, 1, 6)).toBeDefined();
      expect(backend.resumeLongTask('test', work)).toBe(true);
      return { work, store };
    };
    const a = begin(),
      b = begin(),
      short = backend.take('test')!;
    expect(short.longTurn).toBeUndefined();
    expect(backend.finish('test', short, 'completed')).toBe('completed');
    for (const job of [a, b, a, b]) {
      const next = backend.take('test')!;
      expect(next.id).toBe(job.work.id);
      if (next.longTurn === 2) expect(job.store.pause(1, 'quota')).toBeDefined();
      expect(backend.resumeLongTask('test', next)).toBe(true);
    }
    expect(backend.depth('test').depthQueued).toBe(0);
    add('4');
    expect(backend.take('test')?.id).toBeGreaterThan(short.id);
  } finally {
    backend.release('test');
    await storage.close();
  }
});
test.each([0, 1])(
  'после перезапуска учтена сохранённая часть и число неизвестных платных вызовов %s',
  async (pending) => {
    const f = storageFixture();
    let storage = await openStorage(f.path);
    try {
      const scope = scopeFor(storage, 'vk:a'),
        before = queueBackend(storage);
      before.acquire('old', 30000, 10000);
      before.admit(
        'old',
        scope,
        queueMessage('vk:a', '1'),
        () => true,
        queueConfig({ maxQueuedPerChat: 3 }),
      );
      const work = before.take('old')!,
        job = longTaskStore(storage, scope, work.id);
      job.create(plan, [], 1, 1, 6);
      job.beginPlan(1, 'first', 6, false);
      job.receipt(1, 'first', { status: 'confirmed', messageId: '77', version: 1 });
      expect(job.save(1, 'Раздел один', [], 1)?.completed).toBe(1);
      lifecycleBackend(storage).transaction(scope, (db) =>
        db.prepare('UPDATE long_tasks SET pending_calls=? WHERE job_id=?').run(pending, work.id),
      );
      before.release('old');
      await storage.close();
      storage = await openStorage(f.path);
      const after = queueBackend(storage);
      after.acquire('new', 30000, 10000);
      const fresh = scopeFor(storage, 'vk:a');
      const recovered = longTaskStore(storage, fresh, work.id).read();
      expect(recovered?.state).toBe(pending ? 'blocked' : 'active');
      expect(recovered?.sections).toEqual(['Раздел один']);
      if (pending) expect(after.take('new')).toBeNull();
      else expect(after.take('new')?.id).toBe(work.id);
      after.release('new');
    } finally {
      await storage.close();
      f.cleanup();
    }
  },
);
