import { expect, test, vi } from 'vitest';
import { controlFixture } from './helpers/cabinet-controls';
import { createChatQueue } from '../src/core/chat-queue/service';
import { createMessageRouter } from '../src/core/message-router/service';
import { muteHandler } from '../src/core/moderation/mute';
import type { Moderate } from '../src/contracts/moderation';
import { activeMutes } from '../src/storage/mute-status';
import { restriction } from '../src/storage/chat-restrictions';
test('под мутом журналируется только служебная отметка, каждое сообщение удаляется, предупреждения ограничены', async () => {
  const user = 'vk:52';
  let now = Date.now();
  const clock = () => now;
  const moderate = vi.fn<Moderate>(async (_s, _a, current) =>
    current() ? 'confirmed' : 'rejected',
  );
  const { scope, storage, save, db } = await controlFixture({
    clock,
    moderate,
    controlMembers: async () => ({
      complete: true,
      people: 1,
      members: [{ userId: user, role: 'member', joinedAt: 1 }],
    }),
  });
  const publish = vi.fn(async () => true);
  const handler = vi.fn(async () => 'completed' as const);
  const queue = createChatQueue({ tracing: { messageRetentionDays: 30 }, storage, handler });
  await queue.start();
  const incoming = {
    kind: 'message',
    chatId: scope.chatId,
    userId: user,
    authorName: 'Человек',
    isGroupChat: true,
    isAdmin: false,
    isBot: false,
    text: 'Пенёк, секретный текст',
    isMentioned: true,
    isReplyToBot: false,
    attachments: [{ kind: 'photo', reference: 'test-hidden-photo', name: 'секретное фото' }],
  } as const;
  const router = createMessageRouter({
    queue,
    storage,
    mute: muteHandler(
      { storage, moderate, publish, clock, limit: 5, current: () => true },
      new AbortController().signal,
    ),
  });
  const send = (n: number) =>
    router.receive(scope, { ...incoming, messageId: String(n), timestamp: now });
  try {
    expect(await save({ kind: 'mute', user, at: null }, true)).toBe('done');
    const row = restriction(db, scope, user, 'mute', now)!;
    moderate.mockClear();
    await storage.chats.update(scope, { responseMode: 'silent' });
    for (let i = 1; i <= 10; i++) await send(i);
    await send(1);
    expect(moderate).toHaveBeenCalledTimes(10);
    expect(publish).toHaveBeenCalledOnce();
    expect(publish).toHaveBeenCalledWith(
      scope,
      expect.any(String),
      expect.any(Function),
      expect.any(AbortSignal),
      row.revision,
    );
    expect(activeMutes(db, scope, now, user)[0]?.count).toBe(10);
    now += 60000;
    await send(11);
    expect(moderate).toHaveBeenCalledTimes(11);
    expect(publish).toHaveBeenCalledTimes(2);
    expect(handler).not.toHaveBeenCalled();
    const messages = await storage.messages.list(scope, { limit: 20 });
    expect(messages).toHaveLength(11);
    expect(JSON.stringify(messages)).not.toMatch(/секрет|test-hidden-photo/);
    expect(JSON.stringify(publish.mock.calls)).not.toMatch(/секрет|test-hidden-photo/);
    expect(JSON.stringify(moderate.mock.calls)).not.toMatch(/секрет|test-hidden-photo/);
    expect(
      db.prepare("SELECT count(*) FROM messages WHERE purpose='service_notice'").pluck().get(),
    ).toBe(11);
    expect(await save({ kind: 'lift', user, revision: row.revision }, true)).toBe('done');
    expect((await send(12)).decision?.reason).toBe('silent');
    expect(moderate).toHaveBeenCalledTimes(11);
  } finally {
    await queue.stop();
    await storage.close();
  }
});
