import { queueBackend } from '../src/storage/queue-registry';
import { StorageError } from '../src/storage/errors';
import { createLogger } from '../src/logger/index';
import { captureLogs } from './helpers/log-output';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { expect, test, vi } from 'vitest';
import { createChatQueue } from '../src/core/index';
import { openStorage } from '../src/storage/index';
import { storageFixture } from './helpers/storage-fixture';
import { scopeFor } from './helpers/connection-scope';
import { queueMessage, flushQueue } from './helpers/chat-queue';

// Блокирующий вызов драйвера в очереди не должен останавливать таймер читателя.
async function holdRead(path: string) {
  const child = spawn(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
    import Database from 'better-sqlite3';
    const reader = new Database(process.argv[1], { readonly: true });
    reader.exec('BEGIN; SELECT * FROM queue_lease');
    process.stdout.write('locked');
    setTimeout(() => reader.close(), 6300);
  `,
      path,
    ],
    { stdio: ['ignore', 'pipe', 'inherit'] },
  );
  const end = once(child, 'exit');
  await Promise.race([
    once(child.stdout, 'data'),
    end.then(() => {
      throw Error('Читатель остановился до блокировки');
    }),
  ]);
  return { end, close: () => child.kill() };
}

test.each([false, true])(
  'контрольное задание без перезапуска, чтение вторым соединением 6,3 с — %s',
  async (blocked) => {
    const f = storageFixture();
    const storage = await openStorage(f.path);
    const a = scopeFor(storage, 'vk:a');
    const handler = vi.fn(async () => 'completed' as const);
    const queue = createChatQueue({
      storage,
      handler,
      tracing: { messageRetentionDays: 30 },
      config: { renewIntervalMs: 200 },
    });
    let reader: Awaited<ReturnType<typeof holdRead>> | undefined;
    try {
      await queue.start();
      if (blocked) {
        reader = await holdRead(f.path);
        expect((await reader.end)[0]).toBe(0);
      }
      expect(queue.signal.aborted).toBe(false);
      await vi.waitFor(() => expect(queue.isRunning()).toBe(true), { timeout: 4500 });
      await queue.admit(a, queueMessage(a.chatId, 'a1'), () => true);
      await vi.waitFor(() => expect(handler).toHaveBeenCalledOnce());
      expect(queue.signal.aborted).toBe(false);
    } finally {
      reader?.close();
      await queue.stop().catch(() => {});
      await storage.close();
      f.cleanup();
    }
  },
  25000,
);

test.each([true, false])(
  'занятая фиксация в двух беседах сохраняет порядок без повтора платной работы, отмена — %s',
  async (cancel) => {
    vi.useFakeTimers();
    const storage = await openStorage(':memory:');
    const a = scopeFor(storage, 'vk:a'),
      b = scopeFor(storage, 'vk:b');
    const log = captureLogs();
    const calls: string[] = [],
      sent: string[] = [];
    const first = Promise.withResolvers<void>();
    const queue = createChatQueue({
      storage,
      tracing: { messageRetentionDays: 30 },
      logger: createLogger({ destination: log.destination }),
      handler: async (work) => {
        calls.push(work.scope.chatId + '/' + work.jobId);
        if (work.scope.chatId === a.chatId) await first.promise;
        return 'completed';
      },
      onSettled: async (work) => {
        if (work.isCurrent()) sent.push(work.scope.chatId + '/' + work.jobId);
      },
    });
    try {
      await queue.start();
      for (const scope of [a, b])
        await storage.chats.create(scope, { enabled: true, responseMode: 'normal', createdAt: 0 });
      const admit = (scope: typeof a, id: string) =>
        queue.admitRouted(scope, queueMessage(scope.chatId, id), () => ({
          reason: 'mention',
          route: { kind: 'mention', mode: 'normal', isGroupChat: true },
        }));
      await admit(a, '1');
      await admit(a, '2');
      await admit(b, '3');
      await flushQueue();
      expect(calls).toEqual(['vk:a/1', 'vk:b/3']);
      const commit = vi.spyOn(queueBackend(storage), 'finish').mockImplementationOnce(() => {
        throw new StorageError('operation_failed', 'busy');
      });
      first.resolve();
      await flushQueue();
      expect(queue.isRunning()).toBe(false);
      expect(sent).toEqual(['vk:b/3']);
      if (cancel) queue.taskChanged!(a, 1, true);
      await vi.advanceTimersByTimeAsync(1100);
      expect(queue.isRunning()).toBe(true);
      expect(calls).toEqual(['vk:a/1', 'vk:b/3', 'vk:a/2']);
      expect(sent).toEqual(cancel ? ['vk:b/3', 'vk:a/2'] : ['vk:b/3', 'vk:a/1', 'vk:a/2']);
      expect(commit).toHaveBeenCalledTimes(3);
      expect(
        log
          .records()
          .filter((row) => row.event === 'queue_storage')
          .map((row) => [row.stage, row.outcome]),
      ).toEqual([
        ['finish', 'waiting'],
        ['finish', 'recovered'],
      ]);
    } finally {
      first.resolve();
      const stopped = queue.stop().catch(() => {});
      await vi.advanceTimersByTimeAsync(11000);
      await stopped;
      await storage.close();
      vi.useRealTimers();
    }
  },
);

test.each(['io', 'corrupt', 'locked', 'busy'] as const)(
  'отказ при продлении %s не даёт права продолжать после утраты владения',
  async (reason) => {
    vi.useFakeTimers();
    const storage = await openStorage(':memory:');
    const a = scopeFor(storage, 'vk:a');
    const log = captureLogs();
    const backend = queueBackend(storage);
    const result = Promise.withResolvers<'completed'>();
    const sent = vi.fn(async () => {});
    const queue = createChatQueue({
      storage,
      tracing: { messageRetentionDays: 30 },
      logger: createLogger({ destination: log.destination }),
      handler: () => result.promise,
      onSettled: sent,
      config: { leaseMs: 1500, renewIntervalMs: 1000 },
    });
    try {
      await queue.start();
      await queue.admit(a, queueMessage(a.chatId, '1'), () => true);
      await flushQueue();
      vi.spyOn(backend, 'renew').mockImplementationOnce(() => {
        throw new StorageError('operation_failed', reason);
      });
      await vi.advanceTimersByTimeAsync(1000);
      expect(queue.isRunning()).toBe(false);
      expect(queue.signal.aborted).toBe(reason !== 'busy');
      if (reason === 'busy') {
        await vi.advanceTimersByTimeAsync(510);
        backend.acquire('next', 3000, 500);
        await vi.advanceTimersByTimeAsync(600);
        backend.check('next');
      }
      result.resolve('completed');
      await flushQueue();
      expect(sent).not.toHaveBeenCalled();
      expect(queue.signal.aborted).toBe(true);
      const events = log.records().filter((r) => r.event === 'queue_storage');
      expect(events.at(-1)).toMatchObject({
        outcome: 'stopped',
        reason: reason === 'busy' ? 'lost_ownership' : reason,
      });
    } finally {
      result.resolve('completed');
      await queue.stop().catch(() => {});
      await storage.close();
      vi.useRealTimers();
    }
  },
);

test('отказ записи после отправки не вызывает повторную публикацию с неизвестным исходом', async () => {
  vi.useFakeTimers();
  const storage = await openStorage(':memory:');
  const a = scopeFor(storage, 'vk:a');
  const backend = queueBackend(storage);
  const deliver = vi.fn(async () => {
    throw Error('Потеряна квитанция');
  });
  const work = vi.fn(async () => ({
    outcome: 'completed' as const,
    durableDocument: true as const,
  }));
  const queue = createChatQueue({
    storage,
    tracing: { messageRetentionDays: 30 },
    handler: work,
    onSettled: deliver,
  });
  try {
    await queue.start();
    await storage.chats.create(a, { enabled: true, responseMode: 'normal', createdAt: 0 });
    const cleanup = vi.spyOn(backend, 'continueDocumentPublication').mockImplementationOnce(() => {
      throw new StorageError('operation_failed', 'busy');
    });
    await queue.admitRouted(a, queueMessage(a.chatId, '1'), () => ({
      reason: 'mention',
      route: { kind: 'mention', mode: 'normal', isGroupChat: true },
    }));
    await flushQueue();
    expect(queue.isRunning()).toBe(false);
    await vi.advanceTimersByTimeAsync(2100);
    expect(queue.isRunning()).toBe(true);
    expect(cleanup).toHaveBeenCalledTimes(2);
    expect(deliver).toHaveBeenCalledOnce();
    expect(work).toHaveBeenCalledOnce();
  } finally {
    const stopped = queue.stop().catch(() => {});
    await vi.advanceTimersByTimeAsync(11000);
    await stopped;
    await storage.close();
    vi.useRealTimers();
  }
});

test('занятость при остановке активной работы не выбрасывает исключение из stop', async () => {
  vi.useFakeTimers();
  const storage = await openStorage(':memory:');
  const a = scopeFor(storage, 'vk:a');
  const backend = queueBackend(storage);
  const result = Promise.withResolvers<'completed'>();
  const queue = createChatQueue({
    storage,
    tracing: { messageRetentionDays: 30 },
    handler: () => result.promise,
  });
  try {
    await queue.start();
    await queue.admit(a, queueMessage(a.chatId, '1'), () => true);
    await flushQueue();
    const resume = vi.spyOn(backend, 'resumeLongTask').mockImplementationOnce(() => {
      throw new StorageError('operation_failed', 'busy');
    });
    const stopped = queue.stop();
    await vi.advanceTimersByTimeAsync(1100);
    expect(resume).toHaveBeenCalledTimes(2);
    result.resolve('completed');
    await flushQueue();
    await stopped;
    backend.acquire('next', 3000, 500);
    backend.release('next');
  } finally {
    result.resolve('completed');
    await vi.advanceTimersByTimeAsync(11000);
    await queue.stop().catch(() => {});
    await storage.close();
    vi.useRealTimers();
  }
});
