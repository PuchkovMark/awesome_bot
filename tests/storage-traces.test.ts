import { expect, test } from 'vitest';
import Database from 'better-sqlite3';
import { openStorage } from '../src/storage/index';
import { scopeFor } from './helpers/connection-scope';
import { storageFixture } from './helpers/storage-fixture';
import { initialTrace, traceBackend } from '../src/storage/trace-store';
test('чтение scoped, заморожено и отфильтровано по сроку; удаление источника каскадное', async () => {
  const f = storageFixture();
  const s = await openStorage(f.path);
  const db = new Database(f.path);
  try {
    const scope = scopeFor(s, 'vk:a'),
      other = scopeFor(s, 'vk:b');
    await s.messages.append(scope, {
      chatId: 'vk:a',
      messageId: 'm',
      userId: 'vk:u',
      authorName: '',
      role: 'user',
      text: 'SECRET',
      timestamp: 0,
    });
    const id = (await s.messages.list(scope, { limit: 1 }))[0]!.id;
    const now = Date.now();
    db.prepare(
      "INSERT INTO queue_jobs(chat_id,generation,message_id,received_at,expires_at,state,outcome) VALUES(?,?,?,?,?,'terminal','completed')",
    ).run(scope.chatId, scope.generation, id, now, now + 1000);
    db.prepare('INSERT INTO response_traces VALUES(1,?,?,?,?,?,?,?,?)').run(
      scope.chatId,
      scope.generation,
      id,
      now,
      now,
      now + 10000,
      'completed',
      JSON.stringify(initialTrace()),
    );
    const t = await s.traces.get(scope, 1);
    expect(t?.outcome).toBe('completed');
    expect(Object.isFrozen(t?.payload.model)).toBe(true);
    expect(await s.traces.last(other)).toBeNull();
    await expect(s.traces.get({ ...scope }, 1)).rejects.toThrow();
    expect(await s.traces.last(scope)).toEqual(t);
    db.prepare('UPDATE response_traces SET expires_at=?').run(now + 1);
    expect(traceBackend(s).prune(scope, now + 2, 1)).toEqual({ deleted: 1, more: false });
    expect(await s.traces.last(scope)).toBeNull();
    db.prepare('INSERT INTO response_traces VALUES(1,?,?,?,?,?,?,?,?)').run(
      scope.chatId,
      scope.generation,
      id,
      now,
      now,
      now + 10000,
      'completed',
      JSON.stringify(initialTrace()),
    );
    db.pragma('foreign_keys=ON');
    db.prepare('DELETE FROM messages WHERE id=?').run(id);
    expect(await s.traces.last(scope)).toBeNull();
  } finally {
    db.close();
    await s.close();
    f.cleanup();
  }
});
test('подробности ограничены справочником и 4 КиБ, прежняя запись остаётся читаемой', async () => {
  const { fitDiagnostics, operations, operationList } =
    await import('../src/contracts/reply-diagnostics');
  const { minimalTrace } = await import('../src/storage/trace-store');
  const { encodeTrace } = await import('../src/storage/trace-validation');
  const legacy = initialTrace();
  expect(JSON.parse(encodeTrace(legacy, 16384))).toEqual(legacy);
  const call = {
    attempt: 1,
    ordinal: 2,
    parent: 1,
    name: 'history_search',
    outcome: 'success',
    found: 5,
    shown: 2,
    returned: 0,
    repeat: 1,
  } as const;
  const diagnostics = fitDiagnostics({
    version: 1,
    waitMs: 21,
    assessmentMs: null,
    preparationMs: 3,
    modelMs: 5,
    dropped: 0,
    parts: 1,
    topic: 'none',
    attempts: [],
    calls: Array(90).fill(call),
  });
  const value = { ...legacy, diagnostics };
  const length = Buffer.byteLength(JSON.stringify(value));
  expect(encodeTrace(value, length)).not.toContain('SECRET');
  expect(() => encodeTrace(value, length - 1)).toThrow();
  expect(diagnostics.calls.length + diagnostics.dropped).toBe(90);
  expect(diagnostics.dropped).toBeGreaterThan(0);
  expect(operationList(operations(['SECRET', 'history_read']))).toEqual([
    'history_read',
    'unknown',
  ]);
  for (const invalid of [
    { text: 'SECRET' },
    { calls: [{ ...call, name: 'SECRET' }] },
    { modelMs: NaN },
    {
      calls: Array(32).fill({
        ...call,
        found: Number.MAX_SAFE_INTEGER,
        shown: Number.MAX_SAFE_INTEGER,
      }),
    },
  ])
    expect(() =>
      encodeTrace({ ...legacy, diagnostics: { ...diagnostics, ...invalid } }, 65536),
    ).toThrow();
  expect(minimalTrace(value, 'size_exceeded').diagnostics).toMatchObject({
    parts: 1,
    dropped: 90,
    calls: [],
  });
});
