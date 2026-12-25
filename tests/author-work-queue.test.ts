import { expect, test } from 'vitest';
import { queueConfig } from '../src/core/chat-queue/validation';
import { openStorage } from '../src/storage';
import { queueBackend } from '../src/storage/queue-registry';
import { longTaskStore } from '../src/storage/long-task-store';
import { authorWork } from '../src/storage/author-work-control';
import { initialTrace } from '../src/storage/trace-store';
import { tokenBudgetStore } from '../src/storage/token-budget-store';
import { queueMessage } from './helpers/chat-queue';
import { scopeFor } from './helpers/connection-scope';

test.each([false, true])(
  'обращение автора доступно до возврата вызова, ответ на план %s',
  async (reply) => {
    const storage = await openStorage(':memory:');
    const scope = scopeFor(storage, 'vk:2000000069');
    await storage.chats.create(scope, { enabled: true, responseMode: 'normal', createdAt: 0 });
    const q = queueBackend(storage);
    q.acquire('owner', 30000, 10000);
    const submit = (id: string, userId: 'vk:u' | 'vk:v' = 'vk:u', replyToMessageId?: string) =>
      q.admitRouted(
        'owner',
        scope,
        {
          ...queueMessage(scope.chatId, id),
          senderBot: false,
          userId,
          ...(replyToMessageId && { replyToMessageId }),
        },
        () => ({
          reason: 'mention',
          route: { kind: 'mention', mode: 'normal', isGroupChat: true },
        }),
        queueConfig({ maxQueuedPerChat: 1 }),
      );
    try {
      submit('1');
      const root = q.take('owner')!;
      const task = longTaskStore(storage, scope, root.id);
      task.create(
        { title: 'Турнир', stages: ['Время', 'Рассадка'], format: 'txt' },
        [],
        1,
        1,
        6,
        Date.now(),
        false,
        true,
      );
      task.beginPlan(1, 'plan', 6, false);
      task.receipt(1, 'plan', { status: 'confirmed', messageId: '77', version: 1 });
      q.resumeLongTask('owner', root, initialTrace());
      const working = q.take('owner')!;
      const attempt = (work: typeof working, n: number) => {
        const permit = q.admitModelAttempt(
          'owner',
          work,
          undefined,
          () => true,
          Date.now,
          [],
          undefined,
          {
            key: 'job:' + work.id + ':' + n,
            purpose: 'direct',
            input: 400,
            output: 600,
          },
        );
        if (typeof permit !== 'object') throw Error('ожидался допуск');
        permit.sent?.({ executor: 'main', step: 2 });
        return permit;
      };
      const old = attempt(working, 1);
      expect(task.read()?.pendingCalls).toBe(1);
      submit('2', 'vk:v', '77');
      expect(q.take('owner', [], undefined, true)).toBeNull();
      submit('3', 'vk:u', reply ? '77' : undefined);
      submit('4', 'vk:u', '77');
      const stop = q.take('owner', [scope.chatId], undefined, true)!;
      expect(stop?.authorCheck).toBe(true);
      expect(stop?.authorReserve).toBe(true);
      expect(submit('5', 'vk:v').admission.status).toBe('queue_full');
      expect(submit('6').admission.status).toBe('queue_full');
      expect(q.take('owner', [], undefined, true)).toBeNull();
      const mine = authorWork(storage, scope, 'vk:u', stop.id);
      expect(mine.pause(root.id)).toBeGreaterThan(Date.now());
      expect(task.read()?.pendingCalls).toBe(0);
      expect(tokenBudgetStore(storage).read(scope, true, Date.now()).total.reserved).toBe(1000n);
      expect(q.valid('owner', working)).toBe(false);
      expect(q.finish('owner', working, 'completed')).toBeNull();
      expect(q.finish('owner', stop, 'completed')).toBe('completed');
      const second = q.take('owner', [], undefined, true)!;
      expect(second.authorCheck).toBe(true);
      expect(q.finish('owner', second, 'completed')).toBe('completed');
      const other = q.take('owner')!;
      expect(other.id).not.toBe(working.id);
      q.finish('owner', other, 'completed');
      expect(q.take('owner')).toBeNull();
      expect(mine.resume(root.id)).toBe(true);
      const resumed = q.take('owner')!;
      expect(resumed.id).toBe(root.id);
      expect(q.valid('owner', working)).toBe(false);
      expect(q.finish('owner', working, 'completed')).toBeNull();
      const current = attempt(resumed, 2);
      old.recordUsage({ input: 20, output: 10 });
      expect(task.read()?.pendingCalls).toBe(1);
      expect(tokenBudgetStore(storage).read(scope, true, Date.now()).total).toMatchObject({
        reserved: 1000n,
        confirmed: 30n,
      });
      current.recordUsage({ input: 40, output: 20 });
      expect(task.read()?.pendingCalls).toBe(0);
    } finally {
      q.release('owner');
      await storage.close();
    }
  },
);

test('сохранение оригинала ждёт своей очереди и не удерживает работу автора', async () => {
  const storage = await openStorage(':memory:');
  const scope = scopeFor(storage, 'vk:2000000069');
  await storage.chats.create(scope, { enabled: true, responseMode: 'normal', createdAt: 0 });
  const q = queueBackend(storage);
  q.acquire('owner', 30000, 10000);
  const submit = (id: string, text: string, userId: 'vk:u' | 'vk:v') =>
    q.admitRouted(
      'owner',
      scope,
      { ...queueMessage(scope.chatId, id), senderBot: false, userId, text },
      () => ({
        reason: 'name',
        route: { kind: 'name', mode: 'normal', isGroupChat: true },
        skipQuestionnaire: true,
      }),
      queueConfig(),
    );
  try {
    submit('1', 'Пенёк, составь отчёт', 'vk:u');
    const first = q.take('owner')!;
    submit('2', 'Пенёк, сохрани эту анкету', 'vk:u');
    submit('3', ' /СОХРАНИТЬ-АНКЕТУ ', 'vk:v');
    expect(q.take('owner', [scope.chatId], undefined, true)).toBeNull();
    expect(q.finish('owner', first, 'completed')).toBe('completed');
    for (let i = 0; i < 2; i++) {
      const save = q.take('owner')!;
      expect(save.authorCheck).toBeUndefined();
      expect(q.finish('owner', save, 'completed')).toBe('completed');
    }
    expect(q.take('owner')).toBeNull();
  } finally {
    q.release('owner');
    await storage.close();
  }
});

test.each([false, true])(
  'место соседа сохраняется во время ожидания, ответ на исходную работу %s',
  async (linked) => {
    const storage = await openStorage(':memory:');
    const scope = scopeFor(storage, 'vk:2000000069');
    await storage.chats.create(scope, { enabled: true, responseMode: 'normal', createdAt: 0 });
    const q = queueBackend(storage);
    q.acquire('owner', 30000, 10000);
    const submit = (id: string, userId: 'vk:u' | 'vk:v' | 'vk:w') =>
      q.admitRouted(
        'owner',
        scope,
        {
          ...queueMessage(scope.chatId, id),
          senderBot: false,
          userId,
          ...(linked && id === '2' && { replyToMessageId: '1' }),
        },
        () => ({
          reason: 'mention',
          route: { kind: 'mention', mode: 'normal', isGroupChat: true },
        }),
        queueConfig({ maxQueuedPerChat: 1 }),
      ).admission;
    try {
      expect(submit('1', 'vk:u').status).toBe('queued');
      const root = q.take('owner')!;
      expect(submit('2', 'vk:v').status).toBe('queued');
      const question = q.take('owner', [], undefined, true, true);
      expect(submit('3', 'vk:w').status).toBe('queue_full');
      if (!linked) {
        expect(question).toBeNull();
        expect(q.finish('owner', root, 'completed')).toBe('completed');
        expect(q.take('owner')?.authorCheck).toBeUndefined();
        return;
      }
      if (!question) throw Error('ожидался разбор ответа на работу');
      expect(question.authorCheck).toBe(true);
      expect(question.authorReserve).toBeUndefined();
      expect(q.finish('owner', question, 'completed')).toBe('completed');
      expect(submit('4', 'vk:w').status).toBe('queued');
      expect(q.finish('owner', root, 'completed')).toBe('completed');
      expect(q.take('owner')?.messageId).toBeGreaterThan(question.messageId);
    } finally {
      q.release('owner');
      await storage.close();
    }
  },
);
