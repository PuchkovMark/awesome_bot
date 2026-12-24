import { expect, test } from 'vitest';
import { birthdayDelivery } from '../src/storage/birthday-delivery';
import { profileFixture, alice, twin, admin } from './helpers/profile-fact-fixture';
import { scopeFor } from './helpers/connection-scope';
test('до попытки публикации нет записи, достоверный отказ снимает резерв, потеря ответа сохраняет его', async () => {
  const f = await profileFixture();
  try {
    const scope = await f.chat();
    const store = birthdayDelivery(f.storage);
    const now = Date.parse('2027-05-01T08:00Z');
    const event = { sourceChatId: scope.chatId, messageId: 10, timestamp: now };
    expect(store.change(scope, admin, event, { enabled: true }, now)?.minute).toBe(600);
    expect(store.change(scope, admin, event, { enabled: false }, now)).toBeUndefined();
    expect(store.claim(scope, now)).toBeUndefined();
    const due = store.claim(scope, now + 86_400_000)!;
    expect(due.year).toBe(2027);
    const part = () =>
      store.part(
        scope,
        due.year,
        due.day,
        [alice, twin],
        () => true,
        1,
        () => now,
      );
    const first = part();
    expect(store.history(scope, due.year)).toHaveLength(0);
    first.part.attempted();
    expect(() => part().part.attempted()).toThrow();
    first.finish('failed');
    expect(store.history(scope, due.year)).toHaveLength(0);
    const last = part();
    last.part.attempted();
    last.finish('unknown');
    await f.reopen();
    const history = birthdayDelivery(f.storage).history(
      scopeFor(f.storage, scope.chatId),
      due.year,
    );
    expect(history.map((r) => r.sendId)).toEqual([last.part.sendId, last.part.sendId]);
  } finally {
    await f.close();
  }
});
