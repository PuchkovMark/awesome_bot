import { expect, test } from 'vitest';
import { profileFixture, group, neighbor } from '../helpers/profile-fact-fixture';
import { recordQueueLoad } from '../helpers/queue-load-fixture';
import { birthdayCalendar } from '../../src/app/birthday-calendar';
test('в 2000 профилях даты читаются по 100, ожидание шлюза не держит запись другой беседы', async () => {
  const f = await profileFixture();
  try {
    const users = Array.from({ length: 2000 }, (_, i) => `vk:${i + 1000}` as const);
    const scope = await f.chat(group, users);
    const other = await f.chat(neighbor);
    const wait = Promise.withResolvers<void>();
    const sizes: number[] = [];
    const calendar = birthdayCalendar(f.storage, scope, async (_scope, ids) => {
      sizes.push(ids.length);
      await wait.promise;
      return new Map(ids.map((id) => [id, id === users.at(-1) ? { day: 5, month: 1 } : null]));
    });
    const start = performance.now();
    const request = calendar.load(new AbortController().signal, Date.now());
    const startOther = performance.now();
    await f.message(other, 'vk:41', '1', Date.now(), false, 'другая беседа');
    const otherMs = performance.now() - startOther;
    expect(sizes).toEqual([100]);
    wait.resolve();
    const result = await request;
    expect(result.entries.map((item) => item.user)).toEqual([users.at(-1)]);
    expect(sizes).toEqual(Array.from({ length: 20 }, () => 100));
    await recordQueueLoad({
      name: 'birthday-calendar',
      members: users.length,
      batches: sizes.length,
      totalMs: performance.now() - start,
      otherMs,
    });
  } finally {
    await f.close();
  }
});
