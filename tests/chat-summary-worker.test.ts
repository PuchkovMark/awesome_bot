import { recapPeriod } from '../src/core/chat-summaries/recap';
import { expect, test } from 'vitest';
import { openStorage } from '../src/storage/index';
import { scopeFor } from './helpers/connection-scope';
import { lifecycleBackend } from '../src/storage/lifecycle-store';
import { chatSummaryStore } from '../src/storage/chat-summary-store';
import { summaryEngine } from '../src/core/chat-summaries/worker';
import { SummaryFailure, type Compression } from '../src/core/chat-summaries/compress';
import { localDay } from '../src/core/chat-summaries/calendar';
test.each([
  [Date.UTC(2026, 2, 29, 12), 23],
  [Date.UTC(2026, 9, 25, 12), 25],
])('местные полуночи учитывают смену смещения', (at, hours) => {
  const day = localDay(at, 'Europe/Berlin');
  expect(day.to - day.from).toBe(hours! * 3_600_000);
});

test('отложенный фрагмент оставляет другие части тех же суток доступными для фоновой подготовки', async () => {
  const storage = await openStorage(':memory:');
  try {
    const scope = scopeFor(storage, 'vk:42'),
      store = chatSummaryStore(storage);
    const engine = summaryEngine(store, 2),
      day = localDay(Date.UTC(2026, 10, 26, 12), 'UTC');
    const ids = [];
    for (let i = 0; i < 5; i++) {
      const source = await storage.messages.append(scope, {
        chatId: scope.chatId,
        userId: 'vk:1',
        role: 'user',
        messageId: String(i + 1),
        authorName: 'Ира',
        timestamp: day.from + i,
        text: i === 0 ? 'Перенесли в среду.' : 'Обсудили расписание.',
      });
      ids.push(source.id);
    }
    let calls = 0;
    const compression: Compression = {
      sessionId: 'test',
      signal: new AbortController().signal,
      inputLimit: 3500,
      outputLimit: 512,
      async invoke(request) {
        calls++;
        if (request.messages[0]!.text!.includes('Перенесли в среду.'))
          throw new SummaryFailure('output_exhausted');
        return { kind: 'complete', text: 'Обсудили расписание.', usage: { input: 1, output: 1 } };
      },
    };
    const cutoff = ids.at(-1)!;
    const maintain = () =>
      engine.maintain(
        { scope, cutoff, compression, current: () => true },
        day.from,
        day.to,
        day.timezone,
      );
    await maintain();
    const ready = store.entries(scope, day, 'fragment', cutoff);
    expect(ready.flatMap((r) => store.sources(scope, r.id)).sort((a, b) => a - b)).toEqual(
      ids.slice(2),
    );
    expect(store.entries(scope, day, 'day', cutoff)).toEqual([]);
    expect(calls).toBe(3);
    await maintain();
    expect(calls).toBe(3);
  } finally {
    await storage.close();
  }
});
test('порог 249 и 250, две полные части из 620, остаток, позднее дополнение и сдвиг недели', async () => {
  const db = await openStorage(':memory:');
  try {
    const scope = scopeFor(db, 'vk:42'),
      store = chatSummaryStore(db),
      engine = summaryEngine(store, 250);
    const begin = Date.UTC(2026, 10, 18),
      zone = 'Europe/Moscow',
      today = localDay(begin, zone);
    let count = 0,
      calls = 0;
    function append(n: number) {
      lifecycleBackend(db).transaction(scope, (db) => {
        const insert = db.prepare(
          "INSERT INTO messages(chat_id,platform_message_id,user_id,author_name,role,text,timestamp) VALUES(?,?,'vk:1','Ира','user','Зал Б',?)",
        );
        for (let i = 0; i < n; i++) insert.run(scope.chatId, String(++count), begin + count);
      });
    }
    const run = () => ({
      scope,
      cutoff: count,
      current: () => true,
      compression: {
        signal: new AbortController().signal,
        inputLimit: 3500,
        outputLimit: 512,
        sessionId: 'synthetic',
        async invoke() {
          calls++;
          return { kind: 'complete' as const, text: 'Зал Б', usage: { input: 1, output: 1 } };
        },
      },
    });
    append(249);
    await engine.maintain(run(), begin, begin + 1000, zone);
    expect(calls).toBe(0);
    append(1);
    await engine.maintain(run(), begin, begin + 2000, zone);
    expect(store.entries(scope, today, 'fragment', count)).toHaveLength(1);
    append(370);
    await engine.maintain(run(), begin, begin + 3000, zone);
    expect(store.entries(scope, today, 'fragment', count)).toHaveLength(2);
    await engine.maintain(run(), begin, today.to, zone);
    expect(store.entries(scope, today, 'day', count)[0]?.count).toBe(620);
    const previous = count;
    append(1);
    await engine.maintain(run(), begin, today.to, zone);
    expect(store.entries(scope, today, 'day', count)[0]?.count).toBe(621);
    expect(store.entries(scope, today, 'day', previous)[0]?.count).toBe(620);
    const nextDay = localDay(today.to, zone, 1);
    await engine.maintain(run(), begin, nextDay.from, zone);
    expect(
      store.entries(
        scope,
        { from: localDay(nextDay.from, zone, -7).from, to: nextDay.from, timezone: zone },
        'rolling',
        count,
      )[0]?.count,
    ).toBe(621);
  } finally {
    await db.close();
  }
});

test('период пересказа учитывает местные часы, исправно обрабатывает неоднозначность и условные вопросы', () => {
  const now = Date.UTC(2026, 10, 23, 12),
    zone = 'Europe/Moscow';
  expect(recapPeriod('Что было вчера с 10:00 до 11:00?', now, zone)).toEqual({
    from: Date.UTC(2026, 10, 22, 7),
    to: Date.UTC(2026, 10, 22, 8),
    timezone: zone,
  });
  expect(recapPeriod('Дай сводку с 2026-11-22T10:00 по 2026-11-22T11:00', now, zone)).toEqual({
    from: Date.UTC(2026, 10, 22, 7),
    to: Date.UTC(2026, 10, 22, 8),
    timezone: zone,
  });
  expect(recapPeriod('Что было вчера вечером?', now, zone)).toBe('clarify');
  expect(recapPeriod('Что было бы, если бы мы закрыли чат?', now, zone)).toBeNull();
  expect(recapPeriod('Перескажи книгу', now, zone)).toBeNull();
});

test('пока идёт сверка, фон готовит полные фрагменты и откладывает дневной и недельный итоги', async () => {
  const storage = await openStorage(':memory:');
  try {
    const scope = scopeFor(storage, 'vk:42');
    const store = chatSummaryStore(storage, 'recap');
    const engine = summaryEngine(store, 2);
    const day = localDay(Date.UTC(2026, 10, 26, 12), 'Europe/Moscow');
    const life = lifecycleBackend(storage);
    life.transaction(scope, (db) => {
      const append = db.prepare(
        "INSERT INTO messages(chat_id,platform_message_id,user_id,author_name,role,text,timestamp) VALUES(?,?,'vk:1','Ира','user','Выбрали время встречи',?)",
      );
      for (let n = 1; n <= 3; n++) append.run(scope.chatId, String(n), day.from + n);
      db.prepare(
        'INSERT INTO recap_recovery_days(chat_id,generation,timezone,starts_at,ends_at) VALUES (?,?,?,?,?)',
      ).run(scope.chatId, scope.generation, day.timezone, day.from, day.to);
    });
    const run = {
      scope,
      cutoff: 3,
      current: () => true,
      compression: {
        signal: new AbortController().signal,
        inputLimit: 3500,
        outputLimit: 512,
        sessionId: 'synthetic',
        async invoke() {
          return {
            kind: 'complete' as const,
            text: 'Встреча состоится.',
            usage: { input: 1, output: 1 },
          };
        },
      },
    };
    const tick = () => engine.maintain(run, day.from, day.to, day.timezone);
    const week = { ...day, from: localDay(day.to, day.timezone, -7).from };
    await tick();
    const [first] = store.entries(scope, day, 'fragment', 3);
    expect(first?.count).toBe(2);
    expect(store.entries(scope, day, 'day', 3)).toHaveLength(0);
    expect(store.entries(scope, week, 'rolling', 3)).toHaveLength(0);
    life.transaction(scope, (db) =>
      db.prepare('UPDATE recap_recovery_days SET done=1 WHERE chat_id=?').run(scope.chatId),
    );
    await tick();
    expect(store.entries(scope, day, 'fragment', 3).map((row) => row.id)).toContain(first!.id);
    expect(store.entries(scope, day, 'day', 3)[0]?.count).toBe(3);
    expect(store.entries(scope, week, 'rolling', 3)[0]?.count).toBe(3);
  } finally {
    await storage.close();
  }
});
