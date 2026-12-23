import { expect, test } from 'vitest';
import Database from 'better-sqlite3';
import { openStorage } from '../src/storage/index';
import { scopeFor } from './helpers/connection-scope';
import { storageFixture } from './helpers/storage-fixture';
import { initialTrace, traceBackend } from '../src/storage/trace-store';
import { encodeTrace } from '../src/storage/trace-validation';

test('сводка допускает только известный код ошибки и отметку повторного выбора', () => {
  const original = initialTrace();
  const saved = (extra: Record<string, unknown>) =>
    encodeTrace({ ...original, summary: { ...original.summary, ...extra } }, 16384);
  expect(JSON.parse(saved({}))).toEqual(original);
  expect(
    JSON.parse(saved({ errorCode: 'mixed_tool_calls', mixedToolCalls: true })).summary,
  ).toMatchObject({ errorCode: 'mixed_tool_calls', mixedToolCalls: true });
  for (const extra of [
    { errorCode: 'https://example.test/secret' },
    { errorCode: 'constructor' },
    { mixedToolCalls: '{}' },
    { errorMessage: 'PRIVATE' },
  ])
    expect(() => saved(extra)).toThrow();
});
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
  const attempt = {
    attempt: 1,
    step: 1,
    available: 0,
    issued: 0,
    opened: 0,
    phase: 'ordinary',
    retained: null,
  } as const;
  for (const row of [
    attempt,
    { ...attempt, durationMs: 900_000 },
    { ...attempt, outputTokens: 32, reasoningTokens: 0 },
  ]) {
    const payload = { ...legacy, diagnostics: { ...diagnostics, calls: [], attempts: [row] } };
    expect(JSON.parse(encodeTrace(payload, 65536)).diagnostics.attempts).toEqual([row]);
  }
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
    { calls: [], attempts: [{ ...attempt, durationMs: -1 }] },
    { calls: [], attempts: [{ ...attempt, reasoningTokens: 2 }] },
    { calls: [], attempts: [{ ...attempt, outputTokens: 4, reasoningTokens: 5 }] },
    { calls: [], attempts: [{ ...attempt, outputTokens: 4, reasoningTokens: 'private' }] },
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

test('для результата генерации разрешены только код причины и HTTP-статус', () => {
  const event = { operation: 'image_result', outcome: 'unknown', source: 'answer' };
  const save = (extra: object) =>
    JSON.parse(encodeTrace({ ...initialTrace(), media: [{ ...event, ...extra }] }, 16384)).media;
  expect(save({})).toEqual([event]);
  expect(save({ imageIssue: 'http', httpStatus: 502 })).toEqual([
    { ...event, imageIssue: 'http', httpStatus: 502 },
  ]);
  for (const extra of [
    { imageIssue: 'private text' },
    { httpStatus: 0 },
    { httpStatus: 600 },
    { httpStatus: 429.9 },
    { httpStatus: '403' },
    { body: 'private text' },
    { imageIssue: 'http', operation: 'search' },
    { httpStatus: 200, operation: 'image_order' },
  ]) {
    expect(() => save(extra)).toThrow();
  }
});
