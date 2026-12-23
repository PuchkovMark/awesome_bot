import { expect, test } from 'vitest';
import { profileFixture, alice, group } from '../helpers/profile-fact-fixture';
import { recordQueueLoad, summarizeDurations } from '../helpers/queue-load-fixture';
import { readMemberCard } from '../../src/app/cabinet-member-card';
import { memberReport } from '../../src/storage/cabinet-participants';
import { metricsWindow } from '../../src/core/chat-request-metrics';
test('2000 участников, новые сообщения, фильтр и годовая карточка во время записи', async () => {
  const f = await profileFixture();
  try {
    const users = Array.from({ length: 2000 }, (_, i) => `vk:${1000 + i}` as const);
    const scope = await f.chat(group, users);
    f.deliver(scope);
    const target = users.at(-1)!;
    const now = Date.now();
    const times: number[] = [];
    let maxBytes = 0;
    for (let i = 0; i < 12; i++) {
      await Promise.all([
        f.message(scope, target, 't' + i, now - 100 + i),
        f.message(scope, users[i]!, 'o' + i, now - 100 + i),
      ]);
      const clock = performance.now();
      const list = memberReport(
        f.storage,
        alice,
        scope,
        false,
        metricsWindow('year', now),
        '',
        {
          section: 'activity',
          direction: 'desc',
          sort: 'messages',
          limit: 10,
          offset: 0,
          directory: { form: 'empty', search: 'id2999' },
        },
        now,
      );
      const card = readMemberCard(
        f.storage,
        alice,
        {
          operation: 'member_card',
          chatId: group,
          generation: scope.generation,
          user: target,
          view: 'owner',
          period: 'year',
          offset: 0,
        },
        true,
        now,
      );
      times.push(performance.now() - clock);
      expect(list?.forms?.all).toBe(2000);
      expect(list?.members.map((p) => p.user)).toEqual([target]);
      expect(card?.activity.messages).toBe(i + 1);
      expect(card?.gallery.items.length).toBeLessThanOrEqual(12);
      const json = JSON.stringify(card);
      expect(json).not.toContain('base64');
      maxBytes = Math.max(maxBytes, Buffer.byteLength(json));
    }
    expect(maxBytes).toBeLessThan(512 * 1024);
    await recordQueueLoad({
      name: 'member-card',
      members: users.length,
      maxBytes,
      ...summarizeDurations(times),
    });
  } finally {
    await f.close();
  }
});
