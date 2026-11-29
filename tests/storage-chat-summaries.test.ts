import { vi } from 'vitest';
import { applyHistoryRetention } from '../src/storage/history-retention-store';
import { expect, test } from 'vitest';
import { openStorage } from '../src/storage/index';
import { chatSummaryStore } from '../src/storage/chat-summary-store';
import { lifecycleBackend } from '../src/storage/lifecycle-store';
import { scopeFor } from './helpers/connection-scope';
import { storageFixture } from './helpers/storage-fixture';

test('поколение, возобновление захвата и отзыв вложенных сводок по источнику', async () => {
  const files = storageFixture();
  let storage = await openStorage(files.path);
  const period = { from: 0, to: 100, timezone: 'UTC' };
  try {
    let scope = scopeFor(storage, 'vk:10');
    const message = await storage.messages.append(scope, {
      chatId: scope.chatId,
      role: 'user',
      userId: 'vk:5',
      messageId: '1',
      authorName: 'Ира',
      text: 'Ключ принесу',
      timestamp: 10,
      isGroupChat: true,
    });
    const ids = [message.id];
    let store = chatSummaryStore(storage);
    const first = store.claim(scope, period, 'fragment', ids, [], 0);
    expect(first?.kind).toBe('owned');
    expect(store.claim(scope, period, 'fragment', ids, [], 1)).toBeNull();
    await storage.close();
    storage = await openStorage(files.path);
    store = chatSummaryStore(storage);
    scope = scopeFor(storage, 'vk:10');
    const second = store.claim(scope, period, 'fragment', ids, [], 120001);
    if (first?.kind !== 'owned' || second?.kind !== 'owned')
      throw Error('Ожидался повторный захват');
    expect(store.finish(scope, first.id, first.token, 'устаревшее')).toBeNull();
    const fragment = store.finish(scope, second.id, second.token, 'Ключ у Иры')!;
    const daily = store.claim(scope, period, 'day', ids, [fragment.id], 120002);
    if (daily?.kind !== 'owned') throw Error('Ожидалась работа');
    store.finish(scope, daily.id, daily.token, 'Ключ у Иры');
    expect(store.entries(scope, period, 'day', message.id)).toHaveLength(1);
    expect(store.entries(scopeFor(storage, 'vk:11'), period, 'day', message.id)).toHaveLength(0);
    lifecycleBackend(storage).transaction(scope, (db) =>
      db.prepare('DELETE FROM messages WHERE id=?').run(message.id),
    );
    expect(store.current(scope, [fragment.id, daily.id])).toBe(false);
    expect(store.ids(scope, period, message.id)).toEqual([]);
  } finally {
    await storage.close();
    files.cleanup();
  }
});

test.each(['срок', 'очистка'])(
  'сводка перестаёт читаться на границе истории до физического удаления: %s',
  async (kind) => {
    const storage = await openStorage(':memory:');
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1000);
    try {
      const scope = scopeFor(storage, 'vk:42'),
        store = chatSummaryStore(storage);
      const { id } = await storage.messages.append(scope, {
        chatId: scope.chatId,
        messageId: '1',
        userId: 'vk:1',
        authorName: 'Лев',
        text: 'Встреча',
        role: 'user',
        timestamp: 1000,
      });
      const period = { from: 900, to: 1100, timezone: 'UTC' };
      const claim = store.claim(scope, period, 'day', [id], [], 1000);
      if (claim?.kind !== 'owned') throw Error('Нет диапазона');
      store.finish(scope, claim.id, claim.token, 'Встреча');
      lifecycleBackend(storage).transaction(scope, (db) => applyHistoryRetention(db, 100, 1000));
      clock.mockReturnValue(1099);
      expect(store.entries(scope, period, 'day', id)).toHaveLength(1);
      if (kind === 'срок') clock.mockReturnValue(1100);
      else
        lifecycleBackend(storage).transaction(scope, (db) =>
          db
            .prepare(
              'INSERT INTO history_retention_boundaries(chat_id,generation,cleared_through) VALUES(?,?,?)',
            )
            .run(scope.chatId, scope.generation, id),
        );
      expect(store.entries(scope, period, 'day', id)).toHaveLength(0);
      expect(store.current(scope, [claim.id])).toBe(false);
      lifecycleBackend(storage).transaction(scope, (db) =>
        expect(db.prepare('SELECT count(*) FROM messages').pluck().get()).toBe(1),
      );
    } finally {
      clock.mockRestore();
      await storage.close();
    }
  },
);

test('отсрочка переживает перезапуск и действует только для фонового захвата той же редакции', async () => {
  const files = storageFixture();
  let db = await openStorage(files.path);
  const period = { from: 0, to: 100, timezone: 'UTC' };
  try {
    let scope = scopeFor(db, 'vk:10');
    const ids: number[] = [];
    for (const text of ['Решение', 'Дополнение'])
      ids.push(
        (
          await db.messages.append(scope, {
            chatId: scope.chatId,
            role: 'user',
            userId: 'vk:5',
            messageId: text,
            authorName: 'Ира',
            text,
            timestamp: 10,
          })
        ).id,
      );
    let store = chatSummaryStore(db);
    const claim = (time: number, background: boolean, sources = ids.slice(0, 1)) =>
      store.claim(scope, period, 'fragment', sources, [], time, background);
    const first = claim(100, true);
    if (first?.kind !== 'owned') throw Error('Ожидался захват');
    store.release(scope, first.id, first.token, 5000);
    await db.close();
    db = await openStorage(files.path);
    store = chatSummaryStore(db);
    scope = scopeFor(db, 'vk:10');
    expect(claim(4999, true)?.kind).toBe('deferred');
    expect(claim(4999, true, ids)?.kind).toBe('owned');
    const direct = claim(4999, false);
    if (direct?.kind !== 'owned') throw Error('Ожидался прямой захват');
    expect(claim(5000, true)).toBeNull();
    store.release(scope, first.id, first.token, 9000);
    store.release(scope, direct.id, direct.token);
    expect(claim(4999, true)?.kind).toBe('deferred');
    const again = claim(5000, true);
    if (again?.kind !== 'owned') throw Error('Ожидался фоновый захват после отсрочки');
    expect(store.finish(scope, again.id, direct.token, 'Старый результат')).toBeNull();
    store.finish(scope, again.id, again.token, 'Итог');
    store.release(scope, first.id, first.token, 9000);
    expect(claim(5001, true)).toMatchObject({ kind: 'ready', entry: { text: 'Итог' } });
  } finally {
    await db.close();
    files.cleanup();
  }
});

test('подтверждение старой редакции действует только для пересказа и отзывает зависимые итоги', async () => {
  const files = storageFixture(),
    storage = await openStorage(files.path);
  const life = lifecycleBackend(storage);
  try {
    const initial = scopeFor(storage, 'vk:2000000005');
    const { id } = await storage.messages.append(initial, {
      chatId: initial.chatId,
      messageId: '123',
      userId: 'vk:6',
      authorName: 'Ира',
      role: 'user',
      text: 'Старая версия',
      timestamp: 10,
      isGroupChat: true,
    });
    const db = new (await import('better-sqlite3')).default(files.path);
    try {
      db.pragma('foreign_keys=ON');
      db.prepare('INSERT INTO connection_source_boundaries VALUES (?,?,2,?,0,0,0)').run(
        initial.chatId,
        initial.generation,
        id,
      );
      const scope = life.current(initial.chatId, true);
      const recap = chatSummaryStore(storage, 'recap'),
        ordinary = chatSummaryStore(storage);
      const period = { from: 0, to: 100, timezone: 'UTC' };
      db.prepare("INSERT INTO recap_recovery_sources VALUES(?,?,?,'confirmed','Исправлено')").run(
        id,
        scope.chatId,
        scope.generation,
      );
      expect(recap.ids(scope, period, id)).toEqual([id]);
      expect(ordinary.ids(scope, period, id)).toEqual([]);
      expect(recap.messages(scope, [id])[0]?.text).toBe('Исправлено');
      const fragment = recap.claim(scope, period, 'fragment', [id], [], 10);
      if (fragment?.kind !== 'owned') throw Error('ожидался захват');
      expect(recap.finish(scope, fragment.id, fragment.token, 'заметка')).toBeTruthy();
      const day = recap.claim(scope, period, 'day', [id], [fragment.id], 10);
      if (day?.kind !== 'owned') throw Error('ожидался итог');
      recap.finish(scope, day.id, day.token, 'итог');
      expect(ordinary.entries(scope, period, 'day', id)).toEqual([]);
      expect(recap.current(scope, [day.id])).toBe(true);
      db.prepare(
        "UPDATE recap_recovery_sources SET edited_text='Новая версия' WHERE message_id=?",
      ).run(id);
      expect(recap.current(scope, [fragment.id, day.id])).toBe(false);
      db.prepare(
        "UPDATE recap_recovery_sources SET outcome='deleted',edited_text=NULL WHERE message_id=?",
      ).run(id);
      expect(recap.messages(scope, [id])).toEqual([]);
    } finally {
      db.close();
    }
  } finally {
    await storage.close();
    files.cleanup();
  }
});
