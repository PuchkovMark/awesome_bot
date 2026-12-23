import { expect, test, vi } from 'vitest';
import { openStorage, scopeFor } from './helpers/connection-scope';
import { lifecycleBackend } from '../src/storage/lifecycle-store';
import { participantActivityRecheck } from '../src/app/participant-activity-recheck';
import { verifyActivityBatch } from '../src/channels/vk/activity-history';
import type { ActivityBatch, ActivityConfirmation } from '../src/storage/participant-recheck';

const chat = 'vk:2000000042';
const at = Date.UTC(2026, 11, 22);
async function seed(size: number) {
  const storage = await openStorage(':memory:');
  const scope = scopeFor(storage, chat);
  await storage.chats.create(scope, {
    createdAt: at - 100000,
    enabled: true,
    responseMode: 'normal',
  });
  const db = lifecycleBackend(storage).transaction(scope, (db) => db);
  db.exec(`WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<${size})
  INSERT INTO messages(chat_id,platform_message_id,user_id,author_name,role,text,timestamp,sender_bot)
  SELECT '${chat}',cast(n as text),'vk:71','Участник','user','Пример',${at},0 FROM seq;`);
  db.prepare('INSERT INTO connection_source_boundaries VALUES(?,?,1,?,0,0,0)').run(
    chat,
    scope.generation,
    size,
  );
  let now = at + 100;
  let idle = true;
  const task = (
    verify: (batch: ActivityBatch, current: () => boolean) => Promise<ActivityConfirmation>,
  ) =>
    participantActivityRecheck({
      storage,
      signal: new AbortController().signal,
      poll: (select) => select(),
      verify,
      idle: () => idle,
      now: () => now,
    });
  const count = () => db.prepare('SELECT count(*) FROM participant_history_receipts').pluck().get();
  return {
    task,
    db,
    count,
    storage,
    busy: (value: boolean) => {
      idle = !value;
    },
    advance: (ms: number) => {
      now += ms;
    },
  };
}
const all = (batch: ActivityBatch) => ({
  confirmed: new Set(batch.rows.map((row) => row.id)),
  excluded: new Set<number>(),
});

test('сверка одна за раз, по 100, с паузой и продолжением с подтверждённой позиции', async () => {
  const f = await seed(203);
  try {
    const hold = Promise.withResolvers<void>();
    const check = vi.fn(async (batch: ActivityBatch) => {
      expect(f.db.inTransaction).toBe(false);
      await hold.promise;
      return all(batch);
    });
    const runner = f.task(check);
    f.busy(true);
    await runner.step();
    expect(check).not.toHaveBeenCalled();
    f.busy(false);
    const first = runner.step();
    await runner.step();
    expect(check).toHaveBeenCalledOnce();
    hold.resolve();
    await first;
    expect(f.count()).toBe(100);
    const restored = f.task(check);
    f.advance(1999);
    await restored.step();
    expect(check).toHaveBeenCalledOnce();
    f.advance(1);
    await restored.step();
    f.advance(2000);
    await restored.step();
    f.advance(2000);
    await restored.step();
    expect(check.mock.calls.map(([batch]) => batch.rows.length)).toEqual([100, 100, 3]);
    expect(f.count()).toBe(203);
  } finally {
    await f.storage.close();
  }
});

test('пауза на час после трёх отказов и отсутствие бесконечных запросов пропущенных номеров', async () => {
  const f = await seed(5);
  try {
    const check = vi.fn(async (batch: ActivityBatch) => {
      const items = batch.rows.slice(0, 3).map((row, index) => ({
        peer_id: 2000000042,
        conversation_message_id: +row.cmid,
        date: row.at / 1000,
        from_id: index === 1 ? 72 : 71,
        deleted: index === 2,
      }));
      return verifyActivityBatch(
        { request: async () => ({ items, count: items.length }) },
        2000000042,
        batch.rows,
        () => true,
      );
    });
    for (let retry = 0; retry < 3; retry++) check.mockRejectedValueOnce(Error('test'));
    const run = f.task(check);
    await run.step();
    f.advance(4000);
    await run.step();
    f.advance(8000);
    await run.step();
    f.advance(3599999);
    await f.task(check).step();
    expect(check).toHaveBeenCalledTimes(3);
    expect(f.count()).toBe(0);
    f.advance(1);
    await run.step();
    expect(f.count()).toBe(1);
    expect(
      f.db
        .prepare(
          'SELECT reason,count(*) AS n FROM participant_history_missing GROUP BY reason ORDER BY reason',
        )
        .all(),
    ).toEqual([
      { reason: 'excluded', n: 2 },
      { reason: 'unavailable', n: 2 },
    ]);
    f.advance(7200000);
    await run.step();
    expect(check).toHaveBeenCalledTimes(4);
  } finally {
    await f.storage.close();
  }
});

test.each(['смена редакции', 'удаление', 'отключение'])(
  'устаревшая порция не принимается даже частично — %s',
  async (change) => {
    const f = await seed(4);
    try {
      await f
        .task(async (batch) => {
          if (change === 'смена редакции')
            f.db.exec('UPDATE connection_source_boundaries SET revision=revision+1');
          else if (change === 'удаление') f.db.exec('DELETE FROM messages WHERE id=3');
          else f.db.exec('UPDATE chats SET enabled=0');
          return all(batch);
        })
        .step();
      expect(f.count()).toBe(0);
      expect(f.db.prepare('SELECT count(*) FROM participant_history_rechecks').pluck().get()).toBe(
        0,
      );
    } finally {
      await f.storage.close();
    }
  },
);
