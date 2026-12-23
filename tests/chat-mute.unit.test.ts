import { expect, test, vi } from 'vitest';
import { controlFixture } from './helpers/cabinet-controls';
import { muteHandler } from '../src/core/moderation/mute';
import { activeMutes } from '../src/storage/mute-status';
import { addRestriction, liftRestriction } from '../src/storage/chat-restrictions';
test('отказ VK и снятие во время ожидания не приводят к предупреждению', async () => {
  const { storage, scope, db } = await controlFixture();
  const user = 'vk:52';
  const incoming = {
    kind: 'message',
    chatId: scope.chatId,
    userId: user,
    authorName: '',
    isGroupChat: true,
    isAdmin: false,
    isBot: false,
    text: '',
    messageId: '3',
    timestamp: 5,
    isMentioned: false,
    isReplyToBot: false,
    attachments: [],
  } as const;
  const publish = vi.fn(async () => true),
    moderate = vi.fn(async () => 'rejected' as const);
  const check = muteHandler(
    { storage, moderate, publish, limit: 5, current: () => true, clock: () => 5 },
    new AbortController().signal,
  );
  try {
    const id = addRestriction(db, scope, user, 'mute', 5, 10, null)!;
    expect(check(scope, { ...incoming, timestamp: 4 })).toBeUndefined();
    expect(check(scope, { ...incoming, userId: 'vk:55' })).toBeUndefined();
    await check(scope, incoming)?.()?.();
    expect(
      db.prepare('SELECT outcome FROM chat_restrictions WHERE revision=?').pluck().get(id),
    ).toBe('rejected');
    expect(activeMutes(db, scope, 5, user)[0]?.count).toBe(1);
    const apply = check(scope, { ...incoming, messageId: '4' })?.();
    liftRestriction(db, scope, id, user);
    await apply?.();
    expect(moderate).toHaveBeenCalledOnce();
    expect(publish).not.toHaveBeenCalled();
  } finally {
    await storage.close();
  }
});

test('потеря связи при публикации предупреждения не создаёт подтверждение или повтор удаления', async () => {
  const { storage, scope, db } = await controlFixture();
  const user = 'vk:52';
  const incoming = {
    kind: 'message',
    chatId: scope.chatId,
    userId: user,
    authorName: '',
    isGroupChat: true,
    isAdmin: false,
    isBot: false,
    text: '',
    messageId: '7',
    timestamp: 5,
    isMentioned: false,
    isReplyToBot: false,
    attachments: [],
  } as const;
  const moderate = vi.fn(async () => 'confirmed' as const);
  const publish = vi.fn(async () => {
    throw Error('connection_lost');
  });
  const check = muteHandler(
    { storage, moderate, publish, limit: 5, current: () => true, clock: () => 5 },
    new AbortController().signal,
  );
  try {
    addRestriction(db, scope, user, 'mute', 5, 10, null);
    for (let i = 0; i < 2; i++) await check(scope, incoming)?.()?.();
    expect(publish).toHaveBeenCalledOnce();
    expect(moderate).toHaveBeenCalledOnce();
    expect(activeMutes(db, scope, 5, user)[0]?.count).toBe(1);
    expect(db.prepare('SELECT count(*) FROM mute_warnings').pluck().get()).toBe(0);
  } finally {
    await storage.close();
  }
});
