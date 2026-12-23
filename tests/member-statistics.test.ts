import { expect, test } from 'vitest';
import { profileFixture, alice, twin, group } from './helpers/profile-fact-fixture';
import { lifecycleBackend } from '../src/storage/lifecycle-store';
import { metricsWindow } from '../src/core/chat-request-metrics';
import { memberStatistics } from '../src/storage/member-statistics';
import { recordMemberMetrics } from '../src/storage/member-metrics';
import { eraseParticipantActivity } from '../src/storage/participant-activity-store';

test('график и длительность обработки принадлежат автору обращения, повтор не меняет итог', async () => {
  const f = await profileFixture();
  try {
    const scope = await f.chat(group, [alice, twin]);
    f.deliver(scope);
    const now = Date.now();
    const id = await f.message(scope, alice, '25', now - 10);
    await f.message(scope, twin, '26', now - 5);
    lifecycleBackend(f.storage).transaction(scope, (db) => {
      db.prepare('INSERT OR IGNORE INTO participant_requests VALUES (?,?,?,?,?)').run(
        group,
        scope.generation,
        id,
        alice,
        now,
      );
      const read = (user: typeof alice | typeof twin) =>
        memberStatistics(db, scope, user, metricsWindow('today', now), now);
      for (let i = 0; i < 2; i++)
        recordMemberMetrics(db, scope, now, { message: id }, { process_ms: 430, process_count: 1 });
      expect(read(alice)?.timeline.total.count).toBe(1);
      expect(read(alice)?.lastMessage).toBe(now - 10);
      expect(read(alice)?.actions).toContainEqual({
        operation: 'process_ms',
        outcome: 'count',
        amount: 430,
      });
      expect(read(twin)?.actions).toEqual([]);
      eraseParticipantActivity(db, scope, alice);
      expect(read(alice)?.actions).toEqual([]);
    });
  } finally {
    await f.close();
  }
});
