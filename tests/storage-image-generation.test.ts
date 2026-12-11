import { expect, test, vi } from 'vitest';
import Database from 'better-sqlite3';
import type { ConnectionScope, UserId } from '../src/contracts/index';
import { queueConfig } from '../src/core/chat-queue/validation';
import { openStorage } from '../src/storage/index';
import { imageGenerationStore, imageQuotaOverview } from '../src/storage/image-generation-store';
import { queueBackend } from '../src/storage/queue-registry';
import { queueMessage } from './helpers/chat-queue';
import { scopeFor } from './helpers/connection-scope';
import { storageFixture } from './helpers/storage-fixture';

test('личный и общий пределы атомарны, окно скользит и отделено по чату', async () => {
  const files = storageFixture();
  const storage = await openStorage(files.path);
  const db = new Database(files.path);
  const backend = queueBackend(storage);
  const start = Date.now();
  const time = vi.spyOn(Date, 'now').mockReturnValue(start);
  const token = 'image-queue';
  try {
    const first = scopeFor(storage, 'vk:first');
    const other = scopeFor(storage, 'vk:other');
    const privateChat = scopeFor(storage, 'vk:a');
    for (const scope of [first, other, privateChat])
      await storage.chats.create(scope, { enabled: true, responseMode: 'normal', createdAt: 0 });
    let serial = 0;
    function take(scope: ConnectionScope, userId: UserId) {
      const isGroupChat = scope !== privateChat;
      expect(
        backend.admitRouted(
          token,
          scope,
          {
            ...queueMessage(scope.chatId, String(++serial)),
            userId,
            isGroupChat,
            timestamp: Date.now(),
          },
          () => ({
            reason: isGroupChat ? 'mention' : 'direct_message',
            route: {
              kind: isGroupChat ? 'mention' : 'direct_message',
              mode: 'normal',
              isGroupChat,
            },
          }),
          queueConfig({}),
        ).admission.status,
      ).toBe('queued');
      const work = backend.take(token)!;
      return { work, store: imageGenerationStore(storage, scope, work.id) };
    }
    function consume(scope: ConnectionScope, actor: UserId, count: number) {
      const { work, store } = take(scope, actor);
      const slots = Array.from({ length: count }, (_, i) => i);
      const result = store.reserve(slots, work.messageId, count === 1);
      if (result.kind === 'ready') {
        expect(store.reserve(slots, work.messageId, count === 1).kind).toBe('ready');
        for (const slot of slots) expect(store.attempt(slot)).toBe(true);
      }
      store.clear();
      backend.finish(token, work, 'completed');
      return result;
    }
    backend.acquire(token, 30_000, 1000);
    expect(consume(first, 'vk:a', 8)).toEqual({ kind: 'ready' });
    expect(consume(first, 'vk:a', 4)).toMatchObject({ kind: 'limit', available: 2 });
    expect(consume(first, 'vk:a', 1)).toEqual({ kind: 'ready' });
    expect(consume(first, 'vk:a', 1)).toEqual({ kind: 'ready' });
    expect(consume(first, 'vk:a', 1)).toMatchObject({
      kind: 'limit',
      available: 0,
      retryAt: start + 86_400_000,
    });
    expect(imageQuotaOverview(storage, first, true, start)).toMatchObject({
      limit: 30,
      remaining: 20,
      authorLimit: 10,
      decline: { reason: 'author', at: start },
    });
    expect(imageQuotaOverview(storage, other, true, start).decline).toBeNull();
    expect(consume(first, 'vk:b', 10)).toEqual({ kind: 'ready' });
    expect(consume(first, 'vk:c', 10)).toEqual({ kind: 'ready' });
    expect(consume(first, 'vk:d', 1)).toMatchObject({ kind: 'limit', available: 0 });
    expect(imageQuotaOverview(storage, first, true, start).decline?.reason).toBe('chat');
    expect(consume(other, 'vk:a', 1)).toEqual({ kind: 'ready' });
    expect(consume(privateChat, 'vk:a', 10)).toEqual({ kind: 'ready' });
    expect(consume(privateChat, 'vk:a', 1)).toMatchObject({ kind: 'limit', available: 0 });
    expect(db.prepare('SELECT count(*) FROM image_generation_attempts').pluck().get()).toBe(41);
    time.mockReturnValue(start + 86_400_000);
    backend.acquire(token, 30_000, 1000);
    expect(consume(first, 'vk:a', 1)).toEqual({ kind: 'ready' });
  } finally {
    time.mockRestore();
    db.close();
    await storage.close();
    files.cleanup();
  }
}, 20_000);

test('отзыв исходника стирает рабочий рисунок и оставляет только расход в квоте', async () => {
  const files = storageFixture();
  const storage = await openStorage(files.path);
  const db = new Database(files.path);
  db.pragma('foreign_keys=ON');
  const backend = queueBackend(storage);
  const token = 'image-erasure-queue';
  try {
    const scope = scopeFor(storage, 'vk:chat');
    await storage.chats.create(scope, { enabled: true, responseMode: 'normal', createdAt: 0 });
    backend.acquire(token, 30_000, 1000);
    const original = { ...queueMessage(scope.chatId, '1'), timestamp: Date.now() };
    backend.admitRouted(
      token,
      scope,
      original,
      () => ({
        reason: 'mention',
        route: { kind: 'mention', mode: 'normal', isGroupChat: true },
      }),
      queueConfig({}),
    );
    const work = backend.take(token)!;
    const store = imageGenerationStore(storage, scope, work.id);
    expect(store.reserve([0, 2], work.messageId, false).kind).toBe('ready');
    expect(store.attempt(0)).toBe(true);
    store.remember(0, { mediaType: 'image/png', base64: 'c3ludGhldGlj' });
    db.prepare('DELETE FROM messages WHERE id=?').run(work.messageId);
    expect(store.read()).toBeUndefined();
    expect(db.prepare('SELECT job_id,state,photo FROM image_generation_attempts').all()).toEqual([
      { job_id: null, state: 'ready', photo: null },
    ]);
  } finally {
    db.close();
    await storage.close();
    files.cleanup();
  }
});
