import Database from 'better-sqlite3';
import { expect, test } from 'vitest';
import { openStorage } from '../src/storage/index';
import { migrate } from '../src/storage/migrate';
import { migrations } from '../src/storage/migrations/index';
import {
  profileUpdateAllowance,
  tokenBudgetStore,
  tokenBudgetWindowMs,
} from '../src/storage/token-budget-store';
import { lifecycleBackend } from '../src/storage/lifecycle-store';
import { scopeFor } from './helpers/connection-scope';
import { storageFixture } from './helpers/storage-fixture';

const noon = Date.parse('2026-11-23T12:00:00Z');
const attempt = { key: 'job:1:1', purpose: 'direct', input: 1000, output: 500 } as const;

test('обновление с 019 и независимость расхода от журнала и трассировок', async () => {
  const fixture = storageFixture();
  const db = new Database(fixture.path);
  try {
    migrate(db, migrations.slice(0, 19));
    db.exec(`INSERT INTO chat_connections(chat_id,generation,revision,state) VALUES('vk:budget',1,0,'active');
      UPDATE lifecycle_clock SET value=1;
      INSERT INTO chats(chat_id,enabled,response_mode,created_at,timezone) VALUES('vk:budget',1,'normal',0,'UTC');`);
    const previous = db.prepare('SELECT * FROM schema_migrations ORDER BY version').all();
    let storage = await openStorage(fixture.path);
    try {
      const scope = scopeFor(storage, 'vk:budget');
      const store = tokenBudgetStore(storage);
      expect(store.read(scope, true, noon).total.limit).toBe(2_500_000);
      store.update(scope, true, { total: 15000 }, noon);
      expect(store.reserve(scope, true, attempt, noon)).toBe(true);
      store.reconcile(scope, attempt.key, { input: 2000, output: 0 });
      db.exec('DELETE FROM response_traces; DELETE FROM queue_jobs; DELETE FROM messages;');
      expect(
        db.prepare('SELECT * FROM schema_migrations WHERE version<=19 ORDER BY version').all(),
      ).toEqual(previous);
      expect(db.pragma('foreign_key_check')).toEqual([]);
      await storage.close();
      storage = await openStorage(fixture.path);
      const reopened = tokenBudgetStore(storage);
      const current = scopeFor(storage, 'vk:budget');
      expect(reopened.read(current, true, noon + tokenBudgetWindowMs - 1).total).toEqual({
        limit: 15000,
        remaining: 13000,
        confirmed: 2000n,
        reserved: 0n,
        incompleteAttempts: 0,
      });
      expect(reopened.read(current, true, noon + tokenBudgetWindowMs).total.remaining).toBe(15000);
      expect(reopened.read(scopeFor(storage, 'vk:neighbour'), true, noon).total.remaining).toBe(
        2_500_000,
      );
      const life = lifecycleBackend(storage);
      const replacement = life.ownerDecision(life.begin(current.chatId), 'new');
      expect(reopened.read(replacement, true, noon).total.remaining).toBe(2_500_000);
      expect(() => reopened.read(current, true, noon)).toThrow('stale_scope');
      expect(db.prepare('SELECT count(*) FROM token_budget_attempts').pluck().get()).toBe(0);
      expect(db.prepare('SELECT count(*) FROM chat_token_budgets').pluck().get()).toBe(0);
    } finally {
      await storage.close();
    }
  } finally {
    db.close();
    fixture.cleanup();
  }
});

test('отчёт и допуск одинаково применяют ступени до первого снимка и по числу людей', async () => {
  const storage = await openStorage(':memory:');
  try {
    const store = tokenBudgetStore(storage);
    const members = Array.from({ length: 100 }, (_, index) => ({
      userId: `vk:${index + 1}` as const,
      role: 'member' as const,
    }));
    const cases = [
      [null, 2_500_000, 125_000],
      [0, 2_500_000, 125_000],
      [4, 2_500_000, 125_000],
      [19, 2_500_000, 125_000],
      [20, 2_800_000, 140_000],
      [39, 2_800_000, 140_000],
      [40, 3_100_000, 155_000],
      [80, 3_700_000, 185_000],
      [100, 4_000_000, 200_000],
    ] as const;
    for (const [index, [people, limit, profile]] of cases.entries()) {
      const scope = scopeFor(storage, `vk:${2000000041 + index}`);
      if (people !== null) {
        expect(
          store.finishObservation(
            scope,
            store.beginObservation(scope, noon),
            { complete: true, people, members: members.slice(0, people) },
            noon,
          ),
        ).toBe(true);
      }
      const row = store
        .overview(() => true, noon)
        .chats.find(({ chatId }) => chatId === scope.chatId);
      expect(row).toMatchObject({
        people,
        total: { limit, remaining: limit },
        initiative: { limit: 10_000 },
        profileUpdate: { limit: profile },
      });
      expect(store.reserve(scope, true, { ...attempt, input: limit, output: 1 }, noon)).toBe(false);
      expect(store.reserve(scope, true, { ...attempt, input: limit - 1, output: 1 }, noon)).toBe(
        true,
      );
      expect(store.read(scope, true, noon).total).toMatchObject({
        remaining: 0,
        reserved: BigInt(limit),
      });
    }
  } finally {
    await storage.close();
  }
});

test('предел, остаток и точный резерв сохраняют единицы токенов на верхней границе схемы', async () => {
  const files = storageFixture();
  const storage = await openStorage(files.path);
  const db = new Database(files.path);
  try {
    const scope = scopeFor(storage, 'vk:2000000041');
    const store = tokenBudgetStore(storage);
    db.prepare('INSERT INTO chat_token_budgets(chat_id,generation,people) VALUES(?,?,?)').run(
      scope.chatId,
      scope.generation,
      600_479_950_316,
    );
    expect(store.reserve(scope, true, { ...attempt, input: 1, output: 0 }, noon)).toBe(true);
    expect(store.reconcile(scope, attempt.key, { input: 1, output: 0 })).toBe(true);
    expect(store.read(scope, true, noon).total).toEqual({
      limit: 9_007_199_257_000_000n,
      remaining: 9_007_199_256_999_999n,
      confirmed: 1n,
      reserved: 0n,
      incompleteAttempts: 0,
    });
    expect(profileUpdateAllowance(db, scope, true, noon)).toBe(450_359_962_850_000);
    const rest = { ...attempt, key: 'rest', input: Number.MAX_SAFE_INTEGER, output: 2_259_008 };
    expect(store.reserve(scope, true, { ...rest, output: rest.output + 1 }, noon)).toBe(false);
    expect(store.reserve(scope, true, rest, noon)).toBe(true);
    expect(store.read(scope, true, noon).total).toMatchObject({
      reserved: 9_007_199_256_999_999n,
      remaining: 0,
    });
    expect(profileUpdateAllowance(db, scope, true, noon)).toBe(0);
  } finally {
    db.close();
    await storage.close();
    files.cleanup();
  }
});

test('раздельные резервы, нулевая и поздняя сверка, защита от повторного списания', async () => {
  const storage = await openStorage(':memory:');
  try {
    const store = tokenBudgetStore(storage);
    const scope = scopeFor(storage, 'vk:test');
    store.update(scope, true, { total: 1500 }, noon);
    expect(store.reserve(scope, true, { ...attempt, input: 1001 }, noon)).toBe(false);
    expect(store.reserve(scope, true, attempt, noon)).toBe(true);
    expect(store.reserve(scope, true, attempt, noon)).toBe(false);
    expect(
      store.reserve(scope, true, { ...attempt, key: 'other', input: 0, output: 1 }, noon),
    ).toBe(false);
    const snapshot = () => store.read(scope, true, noon + 3 * 60_000).total;
    expect(snapshot()).toMatchObject({ confirmed: 0n, reserved: 1500n, incompleteAttempts: 1 });
    store.reconcile(scope, attempt.key, { input: 0, output: null });
    expect(snapshot()).toMatchObject({ confirmed: 0n, reserved: 500n, incompleteAttempts: 1 });
    store.reconcile(scope, attempt.key, { input: 7, output: 1600 });
    store.reconcile(scope, attempt.key, { input: 8, output: 2000 });
    expect(snapshot()).toMatchObject({
      confirmed: 1600n,
      reserved: 0n,
      remaining: 0,
      incompleteAttempts: 0,
    });
    expect(store.read(scope, true, noon + tokenBudgetWindowMs).total.remaining).toBe(1500);
  } finally {
    await storage.close();
  }
});

test('общение и фоновое сжатие резервируют токены в независимых окнах группы', async () => {
  const storage = await openStorage(':memory:');
  try {
    const store = tokenBudgetStore(storage);
    const scope = scopeFor(storage, 'vk:2000000041');
    const neighbor = scopeFor(storage, 'vk:2000000042');
    const personal = scopeFor(storage, 'vk:41');
    const direct = { ...attempt, input: 2_499_999, output: 1 };
    const summary = { key: 'summary', purpose: 'summary', input: 1_499_000, output: 1000 } as const;
    expect(store.reserve(scope, true, { ...direct, output: 2 }, noon)).toBe(false);
    expect(store.reserve(scope, true, direct, noon)).toBe(true);
    expect(store.reserve(scope, true, { ...summary, output: 1001 }, noon)).toBe(false);
    expect(store.reserve(scope, true, summary, noon)).toBe(true);
    expect(
      lifecycleBackend(storage).transaction(scope, (db) =>
        db.prepare('SELECT count(*) FROM token_budget_attempts').pluck().get(),
      ),
    ).toBe(2);

    store.reconcile(scope, summary.key, { input: 1_499_000, output: null });
    const beforeExpiry = noon + tokenBudgetWindowMs - 1;
    expect(store.read(scope, true, beforeExpiry)).toMatchObject({
      total: { reserved: 2_500_000n, remaining: 0 },
      summary: { confirmed: 1_499_000n, reserved: 1000n, remaining: 0, incompleteAttempts: 1 },
    });
    store.reconcile(scope, summary.key, { input: null, output: 9 });
    expect(store.read(scope, true, beforeExpiry).summary).toMatchObject({
      confirmed: 1_499_009n,
      reserved: 0n,
      remaining: 991,
      incompleteAttempts: 0,
    });
    expect(store.read(scope, true, noon + tokenBudgetWindowMs)).toMatchObject({
      total: { remaining: 2_500_000 },
      summary: { remaining: 1_500_000 },
    });
    expect(store.read(neighbor, true, noon).summary?.remaining).toBe(1_500_000);

    store.update(personal, false, { total: 10 }, noon);
    expect(store.reserve(personal, false, { ...summary, input: 10, output: 0 }, noon)).toBe(true);
    expect(store.reserve(personal, false, { ...attempt, input: 1, output: 0 }, noon)).toBe(false);
    expect(store.read(personal, false, noon)).toMatchObject({
      total: { reserved: 10n, remaining: 0 },
      summary: null,
    });
  } finally {
    await storage.close();
  }
});

test('фоновая доля 5% входит в общий остаток, переживает рестарт и меняется вместе с численностью', async () => {
  const files = storageFixture();
  let first = await openStorage(files.path);
  const second = await openStorage(files.path);
  const chat = 'vk:profile-budget';
  try {
    let scope = scopeFor(first, chat);
    const other = scopeFor(second, chat);
    let store = tokenBudgetStore(first);
    const members = Array.from({ length: 20 }, (_, i) => ({
      userId: `vk:${i + 1}` as const,
      role: 'member' as const,
    }));
    const refresh = (people: number, at: number) =>
      store.finishObservation(
        scope,
        store.beginObservation(scope, at),
        { complete: true, people, members: members.slice(0, people) },
        at,
      );
    expect(refresh(20, noon)).toBe(true);
    const initial = store.read(scope, true, noon);
    expect(initial.total.limit).toBe(2_800_000);
    expect(initial.profileUpdate.limit).toBe(140_000);
    const background = {
      key: 'profile-1',
      purpose: 'profile_update',
      input: 139_900,
      output: 100,
    } as const;
    expect(store.reserve(scope, true, { ...background, input: 139_901 }, noon)).toBe(false);
    expect(store.reserve(scope, true, background, noon)).toBe(true);
    expect(
      tokenBudgetStore(second).reserve(
        other,
        true,
        { ...background, key: 'profile-2', input: 1, output: 0 },
        noon,
      ),
    ).toBe(false);
    expect(store.reserve(scope, true, { ...attempt, input: 2_660_001, output: 0 }, noon)).toBe(
      false,
    );
    expect(store.reserve(scope, true, { ...attempt, input: 2_660_000, output: 0 }, noon)).toBe(
      true,
    );
    expect(store.reconcile(scope, background.key, { input: null, output: 100 })).toBe(true);
    expect(store.read(scope, true, noon).initiative?.remaining).toBe(10_000);
    expect(refresh(19, noon + 10)).toBe(true);
    await first.close();
    first = await openStorage(files.path);
    scope = scopeFor(first, chat);
    store = tokenBudgetStore(first);
    expect(store.read(scope, true, noon + 10).profileUpdate).toEqual({
      limit: 125_000,
      remaining: 0,
      confirmed: 100n,
      reserved: 139_900n,
      incompleteAttempts: 1,
    });
    expect(store.read(scope, true, noon + tokenBudgetWindowMs).profileUpdate.remaining).toBe(
      125_000,
    );
    expect(
      store.update(scope, false, { total: 319 }, noon + tokenBudgetWindowMs).profileUpdate.limit,
    ).toBe(15);
  } finally {
    await first.close();
    await second.close();
    files.cleanup();
  }
});

test('расширение назначения попыток переносит оплаченную инициативу и резерв прямого ответа', async () => {
  const files = storageFixture();
  const db = new Database(files.path);
  try {
    migrate(db, migrations.slice(0, 39));
    db.prepare(
      "INSERT INTO chat_connections(chat_id,generation,revision,state) VALUES('vk:budget',1,0,'active')",
    ).run();
    db.prepare(
      `INSERT INTO token_budget_attempts VALUES
      ('vk:budget',1,'direct',?,'direct',10,30,8,NULL),
      ('vk:budget',1,'initiative',?,'initiative',20,20,12,4)`,
    ).run(noon, noon);
    migrate(db, migrations);
    expect(
      db
        .prepare(
          'SELECT purpose,input_tokens,output_tokens FROM token_budget_attempts ORDER BY purpose',
        )
        .all(),
    ).toEqual([
      { purpose: 'direct', input_tokens: 8, output_tokens: null },
      { purpose: 'initiative', input_tokens: 12, output_tokens: 4 },
    ]);
    expect(db.pragma('foreign_key_check')).toEqual([]);
  } finally {
    db.close();
    files.cleanup();
  }
});

test('полный резерв на генерацию и расход со слов владельца при наличии и потере квитанции', async () => {
  const db = await openStorage(':memory:');
  try {
    const store = tokenBudgetStore(db);
    const scope = scopeFor(db, 'vk:budget');
    const read = () => store.read(scope, true, noon).total;
    const first = { ...attempt, input: 40_256, output: 384_000 };
    expect(store.reserve(scope, true, first, noon)).toBe(true);
    expect(read().reserved).toBe(424_256n);
    expect(store.reconcile(scope, first.key, { input: 40_000, output: 30_000 })).toBe(true);
    expect(read()).toMatchObject({ reserved: 0n, confirmed: 70_000n, remaining: 2_430_000 });
    const search = scopeFor(db, 'vk:search');
    expect(store.reserve(search, true, first, noon)).toBe(true);
    expect(store.reconcile(search, first.key, { input: 40_000, output: 1_000 })).toBe(true);
    expect(store.reserve(search, true, { ...first, key: 'second', input: 45_256 }, noon)).toBe(
      true,
    );
    expect(store.reconcile(search, 'second', { input: 45_000, output: 30_000 })).toBe(true);
    expect(store.read(search, true, noon).total).toMatchObject({
      reserved: 0n,
      confirmed: 116_000n,
      remaining: 2_384_000,
    });
    const lost = scopeFor(db, 'vk:lost');
    expect(store.reserve(lost, true, first, noon)).toBe(true);
    expect(store.read(lost, true, noon).total).toMatchObject({
      reserved: 424_256n,
      confirmed: 0n,
      remaining: 2_075_744,
    });
    expect(store.read(lost, true, noon + tokenBudgetWindowMs).total.remaining).toBe(2_500_000);
  } finally {
    await db.close();
  }
});

test('две сессии сверяют исходную настройку в транзакции, расход не меняет редакцию', async () => {
  const files = storageFixture();
  const first = await openStorage(files.path);
  const second = await openStorage(files.path);
  try {
    const chat = 'vk:2000000001';
    const a = scopeFor(first, chat),
      b = scopeFor(second, chat);
    const left = tokenBudgetStore(first),
      right = tokenBudgetStore(second);
    const original = left.readConfigured(a, true, noon).configured;
    expect(right.reserve(b, true, attempt, noon)).toBe(true);
    expect(left.updateIfCurrent(a, true, { total: 0 }, noon, original)?.total.limit).toBe(0);
    expect(right.updateIfCurrent(b, true, { total: 700 }, noon, original)).toBeNull();
    expect(
      right.updateIfCurrent(b, true, { initiative: 1 }, noon, original)?.initiative?.limit,
    ).toBe(1);
    expect(left.updateIfCurrent(a, true, { total: null }, noon, { total: 0 })?.total.limit).toBe(
      2500000,
    );
    expect(right.readConfigured(b, true, noon).configured).toMatchObject({
      total: null,
      initiative: 1,
    });
  } finally {
    await first.close();
    await second.close();
    files.cleanup();
  }
});
