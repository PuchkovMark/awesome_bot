import { expect, test } from 'vitest';
import { birthdayDelivery } from '../src/storage/birthday-delivery';
import { birthdayWorker } from '../src/app/birthday-delivery';
import { birthdaySources } from '../src/storage/birthday-sources';
import { profileFixture, alice, admin } from './helpers/profile-fact-fixture';
import { scopeFor } from './helpers/connection-scope';

test('совместная отправка один раз, неясный исход допускает только сверку, в новом году снова можно', async () => {
  const f = await profileFixture();
  try {
    const large = 'vk:10000000042';
    const scope = await f.chat(undefined, [alice, large, admin]);
    const store = birthdayDelivery(f.storage);
    let now = Date.parse('2027-02-28T06:00Z');
    let i = 0;
    for (const user of [alice, large, admin] as const) {
      const id = await f.message(scope, user, String(++i), Date.now(), false, 'мой др 29 февраля');
      birthdaySources(f.storage).update(scope, user, id, 'birthdaySet', '29 февраля');
    }
    const id = await f.message(scope, admin, String(++i), Date.now(), false, 'не поздравляй меня');
    birthdaySources(f.storage).update(scope, admin, id, 'birthdayOptOut');
    const sent: string[] = [];
    let verified = 0;
    const create = () =>
      birthdayWorker({
        storage: f.storage,
        signal: new AbortController().signal,
        now: () => now,
        limit: 4,
        current: () => true,
        channel: {
          birthdays: undefined,
          async deliverBirthday(_scope, text, guard, part) {
            expect(await guard.allow()).toBe(true);
            if (part.attemptedAt !== null) {
              verified++;
              part.received('1');
              return 'delivered';
            }
            part.attempted();
            sent.push(text);
            return 'unknown';
          },
        },
      });
    await create().tick(scope);
    expect(sent).toEqual([]);
    store.change(
      scope,
      admin,
      { sourceChatId: scope.chatId, messageId: 10, timestamp: now },
      { enabled: true },
      now,
    );
    await create().tick(scope);
    expect(sent).toEqual([]);
    now += 3600_000;
    await Promise.all([create().tick(scope), create().tick(scope)]);
    expect(sent).toHaveLength(1);
    expect(sent[0]).not.toMatch(/(?:@|\d{4}|февраля|анкета)/u);
    expect(
      store
        .history(scope, 2027)
        .map((row) => row.user)
        .sort(),
    ).toEqual([large, alice]);
    now += 61_000;
    await f.reopen();
    const reopened = scopeFor(f.storage, scope.chatId);
    await create().tick(reopened);
    expect(verified).toBe(1);
    expect(
      birthdayDelivery(f.storage)
        .history(reopened, 2027)
        .map((row) => row.state),
    ).toEqual(['delivered', 'delivered']);
    now += 61_000;
    await create().tick(reopened);
    expect(sent).toHaveLength(1);
    now = Date.parse('2028-02-29T08:00Z');
    await create().tick(reopened);
    expect(sent).toHaveLength(2);
  } finally {
    await f.close();
  }
});
test('каждая часть уточняет в VK только своих адресатов, отключение останавливает остаток', async () => {
  const f = await profileFixture();
  try {
    const ids = Array.from({ length: 25 }, (_, i) => `vk:${i + 41}` as const);
    const scope = await f.chat(undefined, ids);
    const store = birthdayDelivery(f.storage);
    const now = Date.parse('2027-04-01T07:00Z');
    const change = (messageId: number, enabled: boolean) =>
      store.change(
        scope,
        admin,
        { sourceChatId: scope.chatId, messageId, timestamp: now },
        { enabled },
        now,
      );
    change(1, true);
    const sizes: number[] = [];
    let sent = 0;
    const worker = birthdayWorker({
      storage: f.storage,
      signal: new AbortController().signal,
      now: () => now,
      limit: 4,
      current: () => true,
      channel: {
        async birthdays(_scope, requested) {
          sizes.push(requested.length);
          return new Map(requested.map((id) => [id, { day: 1, month: 4 }]));
        },
        async deliverBirthday(_scope, _text, guard, part) {
          expect(guard.isCurrent()).toBe(true);
          part.attempted();
          part.received(String(++sent));
          if (sent === 2) change(2, false);
          return 'delivered';
        },
      },
    });
    await worker.tick(scope);
    expect(sizes).toEqual([25, 12, 12]);
    expect(store.history(scope, 2027)).toHaveLength(24);
    expect(store.read(scope).enabledAt).toBeNull();
  } finally {
    await f.close();
  }
});
