import { expect, test, vi } from 'vitest';
import { controlFixture } from './helpers/cabinet-controls';
import { enforceBans } from '../src/core/moderation/ban';
import { restriction } from '../src/storage/chat-restrictions';
import type { Moderate } from '../src/contracts/moderation';
const user = 'vk:52';
const page = (joinedAt: number) =>
  ({
    complete: true,
    people: 1,
    members: [{ userId: user, role: 'member', kickable: true, joinedAt }],
  }) as const;
test('кик не запрещает вход, бан повторяется один раз на новый подтверждённый период', async () => {
  let now = 20000;
  const clock = () => now;
  const moderate = vi.fn<Moderate>(async (_scope, _action, current) =>
    current() ? 'confirmed' : 'rejected',
  );
  const { scope, db, storage, save } = await controlFixture({
    controlMembers: async () => page(10000),
    clock,
    moderate,
  });
  const publish = vi.fn(async () => true);
  const opts = { storage, moderate, current: () => true, clock, limit: 5, publish };
  const check = (joinedAt: number) =>
    enforceBans(opts, scope, page(joinedAt), new AbortController().signal);
  try {
    expect(await save({ kind: 'kick', user, at: null })).toBe('invalid');
    expect(await save({ kind: 'kick', user, at: null }, true)).toBe('done');
    expect(await check(17000)).toBe(false);
    expect(moderate).toHaveBeenCalledTimes(1);
    expect(await save({ kind: 'ban', user, at: null }, true)).toBe('done');
    const ban = restriction(db, scope, user, 'ban', now)!;
    expect(ban.outcome).toBe('confirmed');
    expect(await check(10000)).toBe(false);
    now += 5000;
    await Promise.all([check(now), check(now)]);
    expect(moderate).toHaveBeenCalledTimes(3);
    expect(publish).toHaveBeenCalledOnce();
    expect(publish).toHaveBeenCalledWith(
      scope,
      expect.stringContaining('до ручного снятия'),
      expect.any(Function),
      expect.any(AbortSignal),
    );
    expect(await save({ kind: 'lift', user, revision: ban.revision }, true)).toBe('done');
    expect(await check(++now)).toBe(false);
  } finally {
    await storage.close();
  }
});
test('отказ VK не отменяет созданную запись бана и не сообщает об успехе', async () => {
  const { db, scope, save, storage } = await controlFixture({
    controlMembers: async () => page(10000),
    moderate: async () => 'rejected',
  });
  try {
    expect(await save({ kind: 'ban', user, at: null }, true)).toBe('banFailed');
    expect(restriction(db, scope, user, 'ban', Date.now())?.outcome).toBe('rejected');
  } finally {
    await storage.close();
  }
});
test('подтверждение не переносится между периодами участия', async () => {
  let time = 10;
  const moderate = vi.fn<Moderate>();
  const { storage, save } = await controlFixture({
    controlMembers: async () => page(++time),
    moderate,
  });
  try {
    expect(await save({ kind: 'ban', user, at: null }, true)).toBe('conflict');
    expect(moderate).not.toHaveBeenCalled();
  } finally {
    await storage.close();
  }
});

test('срок бана задан в часовом поясе группы, повторный вход точно в срок свободен', async () => {
  let now = Date.UTC(2026, 10, 1);
  const clock = () => now;
  const moderate = vi.fn<Moderate>(async () => 'confirmed');
  const { scope, storage, save, db } = await controlFixture({
    clock,
    moderate,
    controlMembers: async () => page(now - 5000),
  });
  const publish = vi.fn(async () => true);
  const opts = { storage, moderate, current: () => true, clock, limit: 5, publish };
  const check = () => enforceBans(opts, scope, page(now), new AbortController().signal);
  try {
    expect(await save({ kind: 'timezone', value: 'Europe/Moscow' })).toBe('done');
    expect(await save({ kind: 'ban', user, at: '2026-11-01T04:00' }, true)).toBe('done');
    const until = now + 3600000;
    expect(restriction(db, scope, user, 'ban', now)?.until).toBe(until);
    now = until - 1000;
    expect(await check()).toBe(true);
    expect(publish).toHaveBeenCalledWith(
      scope,
      expect.stringMatching(/01\.11\.(20)?26.*04:00 \(Europe\/Moscow\)/),
      expect.any(Function),
      expect.any(AbortSignal),
    );
    now = until;
    expect(await check()).toBe(false);
    expect(moderate).toHaveBeenCalledTimes(2);
    expect(publish).toHaveBeenCalledOnce();
  } finally {
    await storage.close();
  }
});
