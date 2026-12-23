import { controlTask } from '../src/storage/task-control';
import { maintainLongTasks } from '../src/storage/long-task-queue';
import { expect, test } from 'vitest';
import { openStorage } from '../src/storage/index';
import { queueBackend } from '../src/storage/queue-registry';
import { lifecycleBackend } from '../src/storage/lifecycle-store';
import { longTaskStore } from '../src/storage/long-task-store';
import { initialTrace } from '../src/storage/trace-store';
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
test.each(['active', 'blocked', 'input'] as const)(
  'после перезапуска сохранены раздел и открытая диагностика работы в состоянии %s',
  async (state) => {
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
      const saved = job.save(1, 'Раздел один', [], 1)!;
      expect(saved.completed).toBe(1);
      if (state === 'input') {
        expect(job.pause(saved.revision, 'input', 'Какой источник использовать?')).toBeDefined();
        expect(before.resumeLongTask('old', work, initialTrace())).toBe(true);
      } else if (state === 'blocked') {
        lifecycleBackend(storage).transaction(scope, (db) =>
          db.prepare('UPDATE long_tasks SET pending_calls=1 WHERE job_id=?').run(work.id),
        );
      }
      before.release('old');
      await storage.close();
      storage = await openStorage(f.path);
      const after = queueBackend(storage);
      after.acquire('new', 30000, 10000);
      const fresh = scopeFor(storage, 'vk:a');
      const restored = longTaskStore(storage, fresh, work.id);
      const recovered = restored.read();
      expect(recovered?.state).toBe(state);
      expect(recovered?.sections).toEqual(['Раздел один']);
      const trace = () => storage.traces.get(fresh, work.id);
      expect(await trace()).toMatchObject({ finishedAt: null, outcome: null });
      if (state === 'active') {
        const next = after.take('new')!;
        expect(next.id).toBe(work.id);
        expect(after.progress('new', next, initialTrace())).toBe(true);
        expect(restored.save(saved.revision, 'Готовый итог', [], 1)?.state).toBe('ready');
        restored.settle('sent');
        expect(after.finish('new', next, 'completed')).toBe('completed');
        expect(await trace()).toMatchObject({
          finishedAt: expect.any(Number),
          outcome: 'completed',
        });
      } else expect(after.take('new')).toBeNull();
      after.release('new');
    } finally {
      await storage.close();
      f.cleanup();
    }
  },
);

test.each(['возвраты', 'истечение', 'отмена'] as const)(
  'пауза в настоящей очереди, %s и открытая диагностика',
  async (mode) => {
    const f = storageFixture();
    let storage = await openStorage(f.path);
    try {
      const chat = 'vk:2000000069';
      let scope = scopeFor(storage, chat);
      await storage.chats.create(scope, { enabled: true, responseMode: 'normal', createdAt: 0 });
      let q = queueBackend(storage);
      q.acquire('hold', 30000, 10000);
      q.admitRouted(
        'hold',
        scope,
        queueMessage(chat, '1'),
        () => ({
          reason: 'mention',
          route: { kind: 'mention', mode: 'normal', isGroupChat: true },
        }),
        queueConfig(),
      );
      let work = q.take('hold')!;
      const id = work.id;
      let store = longTaskStore(storage, scope, id);
      store.create(plan, [], 1, 1, 6);
      store.beginPlan(1, 'p', 6, false);
      store.receipt(1, 'p', { status: 'confirmed', messageId: '888', version: 1 });
      store.save(1, 'Один раздел', [], 1);
      const restart = async () => {
        q.release('hold');
        await storage.close();
        storage = await openStorage(f.path);
        scope = scopeFor(storage, chat);
        q = queueBackend(storage);
        q.acquire('hold', 30000, 10000);
        store = longTaskStore(storage, scope, id);
      };
      if (mode === 'возвраты') {
        for (let turn = 1; turn <= 33; turn++) {
          const paused = store.pause(store.read()!.revision, 'blocked')!;
          expect(q.resumeLongTask('hold', work, initialTrace())).toBe(true);
          if (turn === 32) await restart();
          expect(store.read()).toMatchObject({
            turns: turn,
            sections: ['Один раздел'],
            pendingCalls: 0,
          });
          expect(controlTask(storage, scope, 'vk:u', '888', false, paused.expires - 1).jobId).toBe(
            id,
          );
          work = q.take('hold')!;
          expect(work.id).toBe(id);
        }
        lifecycleBackend(storage).transaction(scope, (db) =>
          db.prepare('UPDATE long_tasks SET pending_calls=1 WHERE job_id=?').run(id),
        );
        expect(q.resumeLongTask('hold', work, initialTrace())).toBe(true);
        expect(controlTask(storage, scope, 'vk:u', '888', false).jobId).toBeUndefined();
        expect(q.take('hold')).toBeNull();
      } else {
        const paused = store.pause(store.read()!.revision, 'input', 'Куда?')!;
        expect(q.resumeLongTask('hold', work, initialTrace())).toBe(true);

        q.admitRouted(
          'hold',
          scope,
          queueMessage(chat, '2'),
          () => ({
            reason: 'mention',
            route: { kind: 'mention', mode: 'normal', isGroupChat: true },
          }),
          queueConfig(),
        );
        const neighbour = q.take('hold')!;
        expect(neighbour.id).not.toBe(id);
        expect(q.finish('hold', neighbour, 'completed')).toBe('completed');
        const closed = await storage.traces.get(scope, neighbour.id);
        expect(closed?.finishedAt).toEqual(expect.any(Number));
        const clean = (at: number) =>
          lifecycleBackend(storage).transaction(scope, (db) => maintainLongTasks(db, at));
        clean(paused.expires - 1);
        expect(await storage.traces.get(scope, id)).toMatchObject({
          outcome: null,
          finishedAt: null,
        });
        const stop = mode === 'отмена' ? paused.expires - 1 : paused.expires;
        if (mode === 'отмена')
          expect(controlTask(storage, scope, 'vk:u', '888', true, stop).jobId).toBe(id);
        clean(paused.expires);
        expect(await storage.traces.get(scope, id)).toMatchObject({
          outcome: 'interrupted',
          finishedAt: stop,
        });
        expect(store.read()).toBeUndefined();
        expect(await storage.traces.get(scope, neighbour.id)).toEqual(closed);
        clean(paused.expires + 1);
        await restart();
        expect(await storage.traces.get(scope, id)).toMatchObject({
          outcome: 'interrupted',
          finishedAt: stop,
        });
      }
      q.release('hold');
    } finally {
      await storage.close();
      f.cleanup();
    }
  },
  18000,
);

test.each(['до фиксации итога', 'до создания документа'] as const)(
  'поправка %s удерживает готовый TXT и возвращает исходное задание после проверки',
  async (phase) => {
    const storage = await openStorage(':memory:');
    const scope = scopeFor(storage, 'vk:2000000069');
    await storage.chats.create(scope, { enabled: true, responseMode: 'normal', createdAt: 0 });
    const backend = queueBackend(storage);
    backend.acquire('edit', 30000, 10000);
    const submit = (id: string, replyToMessageId?: string) =>
      backend.admitRouted(
        'edit',
        scope,
        {
          ...queueMessage(scope.chatId, id),
          senderBot: false,
          ...(replyToMessageId && { replyToMessageId }),
        },
        () => ({
          reason: 'mention',
          route: { kind: 'mention', mode: 'normal', isGroupChat: true },
        }),
        queueConfig(),
      );
    try {
      submit('1');
      const root = backend.take('edit')!;
      const task = longTaskStore(storage, scope, root.id);
      task.create({ ...plan, format: 'txt' }, [], 1, 1, 6, Date.now(), false, true);
      task.beginPlan(1, 'first', 6, false);
      task.receipt(1, 'first', { status: 'confirmed', messageId: '77', version: 1 });
      task.save(1, 'Рассадка.', [], 1);
      backend.resumeLongTask('edit', root, initialTrace());
      const work = backend.take('edit')!;
      expect(task.save(2, 'Начало в 19:00.', [], 1)?.state).toBe('ready');
      if (phase === 'до фиксации итога') submit('2', '77');
      const result = backend.finish('edit', work, 'completed', initialTrace());
      if (phase === 'до создания документа') submit('2', '77');
      expect(result).toBe(phase === 'до фиксации итога' ? null : 'completed');
      expect(backend.publicationValid('edit', work)).toBe(false);
      const author = backend.take('edit')!;
      expect(author.id).not.toBe(root.id);
      expect(backend.take('edit')).toBeNull();
      expect(backend.finish('edit', author, 'completed')).toBe('completed');
      expect(backend.take('edit')!.id).toBe(root.id);
      expect(task.read()?.sections).toEqual(['Рассадка.', 'Начало в 19:00.']);
    } finally {
      backend.release('edit');
      await storage.close();
    }
  },
);
