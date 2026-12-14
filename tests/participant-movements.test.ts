import { expect, test, vi } from 'vitest';
import type { UserId, MembershipEvent } from '../src/contracts/index';
import { metricsWindow } from '../src/core/chat-request-metrics';
import { participantRegistryStore } from '../src/storage/participant-registry';
import { memberReport } from '../src/storage/cabinet-participants';
import { lifecycleBackend } from '../src/storage/lifecycle-store';
import { tokenBudgetStore } from '../src/storage/token-budget-store';
import { openStorage, scopeFor } from './helpers/connection-scope';
import { storageFixture } from './helpers/storage-fixture';

const start = Date.UTC(2026, 11, 10),
  end = start + 86400000 - 1,
  chatId = 'vk:2000000001',
  actorId = 'vk:42';
test('движение за сутки независимо от сообщений, в том же чате после перезапуска', async () => {
  const files = storageFixture();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(start);
  let db = await openStorage(files.path);
  try {
    let scope = scopeFor(db, chatId);
    const ids = Array.from({ length: 10 }, (_, i) => ('vk:' + (i + 10)) as UserId);
    const snapshot = (at: number, members: UserId[]) => {
      const b = tokenBudgetStore(db);
      expect(
        b.finishObservation(
          scope,
          b.beginObservation(scope, at),
          {
            complete: true,
            people: members.length,
            members: members.map((userId) => ({ userId, role: 'member' })),
          },
          at,
        ),
      ).toBe(true);
    };
    const event = (subjectId: UserId, change: MembershipEvent['change'], at: number) =>
      participantRegistryStore(db).observe(
        scope,
        { kind: 'membership', chatId, subjectId, actorId, change, timestamp: at },
        change + at,
      );
    const read = (from = start, through = end, at = end) =>
      participantRegistryStore(db).movements(scope, { from, through, at, names: 'departed' });
    snapshot(start, ids);
    event('vk:90', 'invited', start + 1);
    expect(read().total?.joined).toBe(0);
    const anna = ids[0]!,
      boris = ids[1]!;
    event(anna, 'left', start + 2);
    event(anna, 'left', start + 2);
    event(anna, 'joined', start + 3);
    event(boris, 'removed', start + 4);
    event('vk:30', 'joined', start + 5);
    snapshot(start + 6, [anna, ...ids.slice(2), 'vk:30']);
    const result = read();
    expect(result).toMatchObject({
      coverage: 'complete',
      snapshot: { at: start + 6, people: 10, current: true },
      total: {
        joined: 2,
        departed: 2,
        voluntary: 1,
        removed: 1,
        net: 0,
        joinedPeople: 2,
        departedPeople: 2,
      },
      people: [
        { user: boris, removed: 1 },
        { user: anna, voluntary: 1 },
      ],
    });
    expect(read(start, start + 5, start + 5).snapshot).toBeNull();
    expect(memberReport(db, actorId, scope, false, metricsWindow('today', end))!.total).toEqual(
      result.total,
    );
    expect(await db.messages.list(scope, { limit: 10 })).toEqual([]);
    const other = scopeFor(db, 'vk:2000000002');
    expect(
      participantRegistryStore(db).movements(other, { from: start, through: end, at: end }).total
        ?.departed,
    ).toBe(0);
    expect(() =>
      participantRegistryStore(db).movements(
        { ...scope, generation: scope.generation + 1 },
        { from: start, through: end, at: end },
      ),
    ).toThrow();
    await db.close();
    db = await openStorage(files.path);
    scope = scopeFor(db, chatId);
    expect(read()).toEqual(result);
    event(anna, 'left', start + 7);
    expect(read().total).toMatchObject({ departed: 3, departedPeople: 2 });
    expect(read(start + 3, start + 4).total).toMatchObject({ joined: 1, departed: 1 });
    const b = tokenBudgetStore(db);
    b.finishObservation(
      scope,
      b.beginObservation(scope, start + 8),
      { complete: false },
      start + 8,
    );
    expect(read().snapshot?.current).toBe(false);
    snapshot(start + 12, ids.slice(2));
    expect(read(start + 10)).toMatchObject({ total: { departed: 0 }, uncertain: { departed: 1 } });
    expect(read().total).toMatchObject({ departed: 4 });
    event('vk:30', 'removed', start + 11);
    expect(read(start + 10)).toMatchObject({
      total: { departed: 1, removed: 1 },
      uncertain: { departed: 0 },
    });
  } finally {
    await db.close();
    clock.mockRestore();
    files.cleanup();
  }
});
test('пустое окно наблюдения, разрывы и точный минимум в пробеле', async () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(start);
  const db = await openStorage(':memory:');
  try {
    const scope = scopeFor(db, chatId);
    const store = participantRegistryStore(db);
    const read = () => store.movements(scope, { from: start, through: end, at: end });
    expect(read()).toMatchObject({ coverage: 'complete', total: { departed: 0 }, snapshot: null });
    const from = end + 1 - 6 * 3600000;
    const gap = lifecycleBackend(db).transaction(scope, (d) =>
      d.prepare("INSERT INTO participant_activity_gaps VALUES (?,?,'offline',?,?)"),
    );
    gap.run(chatId, scope.generation, start, from);
    expect(read()).toMatchObject({ coverage: 'partial', observed: [{ from, through: end }] });
    gap.run(chatId, scope.generation, from, end + 1);
    expect(read()).toMatchObject({ coverage: 'none', total: null });
    store.observe(
      scope,
      {
        kind: 'membership',
        chatId,
        subjectId: 'vk:73',
        actorId,
        change: 'removed',
        timestamp: start + 1,
      },
      'id',
    );
    expect(read()).toMatchObject({ coverage: 'partial', total: { removed: 1 }, observed: [] });
  } finally {
    await db.close();
    clock.mockRestore();
  }
});
