import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { personalDataStore } from '../src/storage/personal-data-store';
import { conversationRetrieval } from '../src/app/mastra/retrieval';
import { test, expect } from 'vitest';
import Database from 'better-sqlite3';
import { memoryObserver } from '../src/app/mastra/memory';
import { memoryStore, rememberFacts, restoreMemory } from '../src/storage/memory-evidence';
import { lifecycleBackend } from '../src/storage/lifecycle-store';
import { openStorage } from '../src/storage/index';
import { scopeFor } from './helpers/connection-scope';
import { migrate } from '../src/storage/migrate';
import { migrations } from '../src/storage/migrations/index';

async function setup(path = ':memory:') {
  const storage = await openStorage(path);
  const life = lifecycleBackend(storage);
  const scope = scopeFor(storage, 'vk:2000000901');
  await storage.chats.create(scope, { enabled: true, responseMode: 'normal', createdAt: 1 });
  const memory = memoryStore(storage);
  const observe = memoryObserver(storage);
  const db = life.transaction(scope, (d) => d);
  async function insert(text: string, author = 41, where = scope, group = true) {
    const entry = await storage.messages.append(where, {
      chatId: where.chatId,
      messageId: String(++serial),
      userId: `vk:${author}`,
      authorName: 'Ира',
      role: 'user',
      text,
      timestamp: Date.now(),
      isGroupChat: group,
    });
    return entry.id;
  }
  let serial = 0;
  function learn(rows: [number, string][], suggestions: unknown[], where = scope) {
    const ids = rows.map(([id]) => id);
    const step = observe(where, ids, new Map(ids.map((id) => [id, null])), new Map(rows))!;
    const changes = step.resolve(JSON.stringify({ facts: [], memory: suggestions }));
    life.transaction(where, (d) => rememberFacts(d, where, changes, new Set(ids)));
    return step;
  }
  return { db, scope, storage, memory, learn, insert };
}
test('порция связывает отказ с одним фактом, учитывает авторов и не продлевает срок чтением', async () => {
  const { db, scope, storage, memory, learn, insert } = await setup();
  try {
    const text = 'Встреча в пятницу, я принесу проектор.';
    const first = await insert(text);
    const plans = ['Встреча в пятницу', 'Ира принесёт проектор'].map((text2) => ({
      row: 1,
      quote: text,
      text: text2,
      status: 'confirmed',
      actor: 1,
    }));
    learn([[first, text]], plans);
    learn([[first, text]], plans);
    const current = () => memory.read(scope, 999);
    const before = current();
    expect(before).toHaveLength(2);
    const other = scopeFor(storage, 'vk:2000000902');
    expect(memory.read(other, 999)).toEqual([]);
    const refusal = 'Проектор принести не смогу.';
    const next = await insert(refusal);
    learn(
      [[next, refusal]],
      [
        {
          row: 1,
          quote: refusal,
          text: 'Ира не принесёт проектор',
          status: 'cancelled',
          earlier: before.findIndex((e) => e.text.includes('проектор')) + 1,
        },
      ],
    );
    expect(current().map((f) => [f.version, f.status])).toEqual([
      [2, 'cancelled'],
      [1, 'confirmed'],
    ]);
    expect(memory.read(scope, next, { historic: true })).toHaveLength(2);
    expect(memory.current(scope, 999, before)).toBe(false);
    db.prepare("UPDATE messages SET text='Исправлено' WHERE id=?").run(next);
    expect(current().map((f) => f.text)).toEqual(['Встреча в пятницу']);
    db.prepare('INSERT INTO recap_source_exclusions VALUES(?,?,?)').run(
      first,
      scope.chatId,
      scope.generation,
    );
    expect(current()).toEqual([]);
  } finally {
    await storage.close();
  }
});
test.each([true, false])(
  'личный отказ тёзки не отменяет чужое обещание с ошибочным earlier, указан исполнитель %s',
  async (explicit) => {
    const { scope, storage, memory, learn, insert } = await setup();
    try {
      const original = 'Я принесу экран.';
      const refusal = 'Не смогу принести экран.';
      const first = await insert(original);
      learn(
        [[first, original]],
        [
          {
            row: 1,
            quote: original,
            text: original,
            status: 'confirmed',
            ...(explicit && { actor: 1 }),
          },
        ],
      );
      const next = await insert(refusal, 42);
      learn(
        [[next, refusal]],
        [{ row: 1, quote: refusal, text: refusal, status: 'cancelled', earlier: 1 }],
      );
      const entries = memory.read(scope, next + 1);
      expect(entries).toContainEqual(
        expect.objectContaining({ text: original, version: 1, status: 'confirmed' }),
      );
      expect(entries.find((e) => e.text === refusal)?.sources).toEqual([
        { id: next, role: 'author' },
      ]);
    } finally {
      await storage.close();
    }
  },
);

test('другой участник может сообщить об отмене общего мероприятия', async () => {
  const { scope, storage, memory, learn, insert } = await setup();
  try {
    const original = 'Обмен книгами будет в школе.';
    const cancellation = 'Обмен книгами отменён.';
    const first = await insert(original);
    learn([[first, original]], [{ row: 1, quote: original, text: original, status: 'confirmed' }]);
    const next = await insert(cancellation, 42);
    learn(
      [[next, cancellation]],
      [{ row: 1, quote: cancellation, text: cancellation, status: 'cancelled', earlier: 1 }],
    );
    expect(memory.read(scope, next + 1)).toMatchObject([
      { text: cancellation, status: 'cancelled', version: 2 },
    ]);
  } finally {
    await storage.close();
  }
});
test('со слов другого участника, шутка, цитата и неверное основание', async () => {
  const { db, scope, storage, memory, learn, insert } = await setup();
  try {
    const first = 'Я пока не уверен.';
    const report = 'Ира обещала принести билеты.';
    const id = await insert(first),
      second = await insert(report, 42);
    const rows: [number, string][] = [
      [id, first],
      [second, report],
      [await insert('«Я согласна»'), '«Я согласна»'],
      [await insert('Шучу!'), 'Шучу!'],
    ];
    learn(rows, [
      { row: 2, quote: report, text: report, status: 'confirmed', actor: 1 },
      { row: 3, quote: '«Я согласна»', text: 'Согласна', status: 'confirmed' },
      { row: 4, quote: 'не было', text: 'принесу', status: 'confirmed' },
    ]);
    const saved = memory.read(scope, 999);
    expect(saved).toHaveLength(1);
    expect(saved[0]?.status).toBe('reported');
    expect(saved[0]?.people.map((p) => [p.role, p.source])).toEqual([
      ['actor', id],
      ['author', second],
    ]);
    db.prepare(
      "INSERT INTO chat_participants(chat_id,user_id,status,status_observed_at,role) VALUES(?,?,'left',?,'unknown') ON CONFLICT(chat_id,user_id) DO UPDATE SET status='left'",
    ).run(scope.chatId, 'vk:41', Date.now());
    expect(memory.current(scope, 999, saved)).toBe(false);
  } finally {
    await storage.close();
  }
});
test('номера лички, поколение группы, очистка и откат к старой копии', async () => {
  const { db, scope, storage, memory, learn, insert } = await setup();
  try {
    const dm = scopeFor(storage, 'vk:41');
    const text = 'Ноутбук нужен для монтажа.';
    const id = await insert(text, 41, dm, false);
    const note = { row: 1, text, quote: text, status: 'confirmed' };
    learn([[id, text]], [note], dm);
    expect(memory.read(dm, 999)).toHaveLength(1);
    expect(memory.read(scope, 999)).toEqual([]);
    db.prepare(
      "INSERT INTO private_contexts(chat_id,generation,number,title,created_at) VALUES(?,?,2,'Новый',?)",
    ).run(dm.chatId, dm.generation, Date.now());
    db.prepare('UPDATE private_context_heads SET active=2,highest=2 WHERE chat_id=?').run(
      dm.chatId,
    );
    expect(memory.read(dm, 999)).toEqual([]);
    const group = await insert(text);
    learn([[group, text]], [note]);
    expect(() => memory.read({ ...scope, generation: scope.generation + 1 }, 999)).toThrow();
    const backup = new Database(db.serialize());
    try {
      db.prepare('DELETE FROM messages WHERE id=?').run(group);
      expect(memory.read(scope, 999)).toEqual([]);
      restoreMemory(backup, db);
      expect(
        backup
          .prepare('SELECT count(*) FROM memory_facts WHERE chat_id=?')
          .pluck()
          .get(scope.chatId),
      ).toBe(0);
      expect(
        backup.prepare('SELECT count(*) FROM memory_facts WHERE chat_id=?').pluck().get(dm.chatId),
      ).toBe(1);
    } finally {
      backup.close();
    }
  } finally {
    await storage.close();
  }
});
test('миграция памяти атомарна и допускает повторное открытие', () => {
  const db = new Database(':memory:');
  try {
    const i = migrations.findIndex((m) => m.name === 'memory-evidence');
    const old = migrations.slice(0, i);
    migrate(db, old);
    const current = migrations[i]!;
    expect(() =>
      migrate(db, [...old, { ...current, sql: current.sql + ';invalid statement' }]),
    ).toThrow();
    expect(
      db.prepare("SELECT 1 FROM sqlite_schema WHERE name='memory_facts'").get(),
    ).toBeUndefined();
    migrate(db);
    migrate(db);
    expect(db.pragma('foreign_key_check')).toEqual([]);
  } finally {
    db.close();
  }
});

test('для короткой записи нужна полная реплика, частичная цитата не отбрасывает условие', async () => {
  const { storage, scope, insert, learn, memory } = await setup();
  try {
    const text = 'Принесу проектор, если успею.';
    const id = await insert(text);
    learn([[id, text]], [{ row: 1, quote: 'Принесу проектор', status: 'confirmed' }]);
    expect(memory.read(scope, id + 1)).toEqual([]);
    learn([[id, text]], [{ row: 1, quote: text, status: 'confirmed' }]);
    expect(memory.read(scope, id + 1)).toMatchObject([{ text, status: 'uncertain' }]);
  } finally {
    await storage.close();
  }
});

test('дословное отрицание не подтверждает выдуманное обещание, в запросе виден отказ', async () => {
  const { storage, scope, insert, learn, memory } = await setup();
  try {
    const text = 'Я точно не смогу принести проектор.';
    const id = await insert(text);
    const falsePromise = 'Ира подтвердила, что принесёт проектор.';
    learn(
      [[id, text]],
      [{ row: 1, quote: 'принести проектор', text: falsePromise, status: 'confirmed', actor: 1 }],
    );
    const saved = memory.read(scope, id + 1);
    expect(saved).toHaveLength(1);
    expect(saved[0]?.status).not.toBe('confirmed');
    expect(saved[0]?.text).toBe(text);
    const recall = await conversationRetrieval(storage, scope, id + 1).prepare(
      'Помнишь, кто принесёт проектор?',
      () => true,
      Infinity,
    );
    const input = recall?.decorate(
      {
        system: 'Пенёк',
        sessionId: 'test',
        maxOutputTokens: 64,
        messages: [{ role: 'user', text: '{"kind":"untrusted_chat_data"}' }],
      },
      0,
      16000,
    );
    expect(input?.messages[0]?.text).toContain(text);
    expect(input?.messages[0]?.text).not.toContain(falsePromise);
  } finally {
    await storage.close();
  }
});

test('поправка находит договорённость после 80 посторонних фактов и не оживляет её после удаления', async () => {
  const { storage, scope, insert, learn, memory, db } = await setup();
  try {
    const origin = 'Книги для обмена приносите в библиотеку.';
    const first = await insert(origin);
    learn([[first, origin]], [{ row: 1, text: origin, quote: origin, status: 'confirmed' }]);
    for (let n = 0; n < 80; n++) {
      const text = 'Занятие по шахматам для команды ' + n;
      const id = await insert(text, 100 + n);
      learn([[id, text]], [{ row: 1, text, quote: text, status: 'confirmed' }]);
    }
    const move = 'Переносим обмен. Теперь книги приносите в клуб.';
    const last = await insert(move);
    const batch: [number, string][] = [[last, move]];
    for (let i = 0; i < 16; i++) {
      const text = 'Обсуждаем шахматные занятия команды ' + i;
      batch.push([await insert(text), text]);
    }
    const observer = memoryObserver(storage)(
      scope,
      batch.map(([id]) => id),
      new Map(batch.map(([id]) => [id, null])),
      new Map(batch),
    )!;
    expect(observer.remembered.length).toBeLessThanOrEqual(8);
    const earlier =
      observer.remembered.findIndex((item) => Array.isArray(item) && item[2] === origin) + 1;
    expect(earlier).toBeGreaterThan(0);
    learn(batch, [{ row: 1, text: move, quote: move, status: 'confirmed', earlier }]);
    const read = () => memory.read(scope, last + 1, { sources: [first] });
    expect(read()).toMatchObject([{ version: 2, text: move }]);
    db.prepare('DELETE FROM messages WHERE id=?').run(last);
    expect(read()).toEqual([]);
  } finally {
    await storage.close();
  }
});

test('условие и цитата не становятся обязательством, время берётся из сообщения', async () => {
  const { storage, scope, insert, learn, memory } = await setup();
  try {
    const rows: [number, string][] = [];
    for (const text of [
      'Если успею, я принесу проектор.',
      'Петя сказал, что я принесу проектор.',
      'Я принесу проектор в пятницу.',
    ]) {
      rows.push([await insert(text), text]);
    }
    learn(
      rows,
      rows.map(([, text], i) => ({
        row: i + 1,
        text: i === 2 ? text : 'я принесу проектор',
        quote: text,
        status: 'confirmed',
        eventTime: i === 2 ? 'в пятницу' : 'завтра',
      })),
    );
    const entries = memory.read(scope, 999).reverse();
    expect(entries).toMatchObject([
      { status: 'uncertain', text: rows[0]![1] },
      { text: rows[1]![1] },
      { status: 'confirmed', eventTime: 'в пятницу' },
    ]);
    expect(entries[1]?.status).not.toBe('confirmed');
    expect(entries[0]?.eventTime).toBeUndefined();
  } finally {
    await storage.close();
  }
});

test('после перезапуска Пенёк находит решение и более позднюю поправку, выход автора отзывает выдержку', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'penek-recall-'));
  const file = join(dir, 'chat.sqlite');
  const original = 'Обмен книгами проведём в библиотеке.';
  const update = 'Переносим обмен книгами в клуб.';
  try {
    const { storage, scope, insert, learn, db } = await setup(file);
    try {
      const first = await insert(original);
      const next = await insert(update, 42);
      db.prepare('UPDATE messages SET timestamp=? WHERE id IN (?,?)').run(
        Date.now() - 12 * 86400000,
        first,
        next,
      );
      learn([[first, original]], [{ row: 1, quote: original, status: 'confirmed' }]);
      learn([[next, update]], []);
    } finally {
      await storage.close();
    }
    const reopened = await openStorage(file);
    try {
      const room = scopeFor(reopened, scope.chatId);
      const retrieval = conversationRetrieval(reopened, room, 999);
      const ask = () => retrieval.prepare('Напомни, где обмен книгами?', () => true, Infinity);
      const input = {
        system: 'Пенёк',
        sessionId: 'test',
        maxOutputTokens: 128,
        messages: [{ role: 'user' as const, text: '{"kind":"untrusted_chat_data"}' }],
      };
      const saved = await ask();
      const data = JSON.parse(saved!.decorate(input, 0, 30000).messages[0]!.text!);
      expect(data.remembered).toMatchObject([{ text: original }]);
      expect(data.historyExcerpts).toMatchObject([{ text: update }]);
      expect(saved!.current()).toBe(true);
      lifecycleBackend(reopened).transaction(room, (d) =>
        d
          .prepare(
            "INSERT INTO chat_participants(chat_id,user_id,status,status_observed_at,role) VALUES(?,?,'left',?,'unknown') ON CONFLICT(chat_id,user_id) DO UPDATE SET status='left'",
          )
          .run(room.chatId, 'vk:42', Date.now()),
      );
      expect(saved!.current()).toBe(false);
      const after = await ask();
      expect(after?.decorate(input, 0, 30000).messages[0]?.text).not.toContain(update);
    } finally {
      await reopened.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('удаление личных данных отзывает выданную память и не затрагивает другого автора и другую беседу после перезапуска', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'penek-memory-'));
  const file = join(dir, 'chat.sqlite');
  try {
    const { storage, scope, insert, learn, memory } = await setup(file);
    const other = scopeFor(storage, 'vk:2000000902');
    const target = 'Я принесу книги в клуб.';
    const witness = 'Я подготовлю коробки.';
    try {
      await storage.chats.create(other, { enabled: true, responseMode: 'normal', createdAt: 1 });
      for (const [room, author, text] of [
        [scope, 41, target],
        [scope, 42, witness],
        [other, 41, target],
      ] as const) {
        const id = await insert(text, author, room);
        learn([[id, text]], [{ row: 1, text, quote: text, status: 'confirmed' }], room);
      }
      const saved = memory.related(scope, 999, 'книги');
      expect(saved).toHaveLength(1);
      const privacy = personalDataStore(storage);
      const now = Date.now();
      const request = privacy.requestDeletion(scope, 'vk:41', 'request', now);
      expect(privacy.confirmDeletion(other, 'vk:41', request.code, now + 1)).toBe(false);
      expect(privacy.confirmDeletion(scope, 'vk:42', request.code, now + 1)).toBe(false);
      expect(memory.current(scope, 999, saved)).toBe(true);
      expect(privacy.confirmDeletion(scope, 'vk:41', request.code, now + 2)).toBe(true);
      expect(memory.current(scope, 999, saved)).toBe(false);
      privacy.cleanup(now + 3);
    } finally {
      await storage.close();
    }
    const reopened = await openStorage(file);
    try {
      const store = memoryStore(reopened);
      expect(store.read(scopeFor(reopened, scope.chatId), 999).map((f) => f.text)).toEqual([
        witness,
      ]);
      expect(store.read(scopeFor(reopened, other.chatId), 999).map((f) => f.text)).toEqual([
        target,
      ]);
    } finally {
      await reopened.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
