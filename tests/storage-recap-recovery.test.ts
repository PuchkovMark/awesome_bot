import Database from 'better-sqlite3';
import { expect, test } from 'vitest';
import { migrate } from '../src/storage/migrate';
import { migrations } from '../src/storage/migrations/index';
import {
  recapRecoveryStore,
  recoveryPeriods,
  recoveryStatus,
} from '../src/storage/recap-recovery-store';
import { chatSummaryStore } from '../src/storage/chat-summary-store';
import { lifecycleBackend } from '../src/storage/lifecycle-store';
import { openStorage } from '../src/storage/storage';
import { scopeFor } from './helpers/connection-scope';
import { storageFixture } from './helpers/storage-fixture';

test('исключение из пересказа отзывает готовый итог, сохраняет журнал и переживает повтор сверки', async () => {
  const files = storageFixture();
  const storage = await openStorage(files.path);
  const db = new Database(files.path);
  try {
    const life = lifecycleBackend(storage);
    const period = recoveryPeriods('2026-11-26', '2026-11-26', 'Europe/Moscow')[0]!;
    const [first, neighbor] = ['vk:2000000005', 'vk:2000000006'] as const;
    const scope = scopeFor(storage, first),
      other = scopeFor(storage, neighbor);
    const append = async (s: typeof scope) => {
      await storage.chats.create(s, {
        enabled: true,
        responseMode: 'normal',
        createdAt: period.from,
      });
      return (
        await storage.messages.append(s, {
          chatId: s.chatId,
          userId: 'vk:42',
          authorName: 'Ира',
          role: 'user',
          messageId: '18',
          timestamp: period.from + 1,
          text: 'Решение записано',
        })
      ).id;
    };
    const id = await append(scope),
      neighborId = await append(other);
    const recap = chatSummaryStore(storage, 'recap');
    const claim = recap.claim(scope, period, 'day', [id], [], period.to);
    if (claim?.kind !== 'owned') throw Error('Ожидался захват итога');
    recap.finish(scope, claim.id, claim.token, 'Готовый итог');
    life.transaction(scope, (db) => {
      db.prepare('INSERT INTO recap_source_exclusions VALUES(?,?,?)').run(
        id,
        first,
        scope.generation,
      );
      expect(recoveryStatus(db, first, scope.generation, period)).toMatchObject({
        conversation: 1,
        available: 0,
        excluded: { operator_excluded: 1 },
        dayReady: false,
      });
    });
    expect(recap.current(scope, [claim.id])).toBe(false);
    expect(recap.messages(scope, [id])).toEqual([]);
    expect(recap.recoveryCoverage(scope, period, id)).toEqual({ pending: false, partial: true });
    expect(chatSummaryStore(storage).messages(scope, [id])).toHaveLength(1);
    expect(recap.ids(other, period, neighborId)).toEqual([neighborId]);
    db.prepare('INSERT INTO connection_source_boundaries VALUES(?,?,1,?,0,0,0)').run(
      first,
      scope.generation,
      id,
    );
    const current = life.current(first, true);
    const recovery = recapRecoveryStore(storage);
    recovery.enqueue(current, [period]);
    const batch = recovery.batch(current)!;
    expect(batch.rows).toEqual([]);
    expect(recovery.finish(batch, [], () => true)).toBe(true);
    expect(recap.recoveryCoverage(current, period, id)).toEqual({ pending: false, partial: true });
    expect(
      life.transaction(current, (db) =>
        db.prepare('SELECT count(*) FROM messages WHERE id=?').pluck().get(id),
      ),
    ).toBe(1);
  } finally {
    db.close();
    await storage.close();
    files.cleanup();
  }
});

test('обновление версии 64 считает местные сутки и сохраняет границу каждой беседы', () => {
  const db = new Database(':memory:');
  try {
    db.pragma('foreign_keys=ON');
    migrate(db, migrations.slice(0, 64));
    const chat = 'vk:2000000005',
      other = 'vk:2000000006';
    const period = recoveryPeriods('2026-11-28', '2026-11-28', 'Europe/Moscow')[0]!;
    expect(period.from).toBe(Date.UTC(2026, 10, 27, 21));
    for (const [index, peer] of [chat, other].entries()) {
      db.prepare(
        "INSERT INTO chat_connections(chat_id,generation,revision,state) VALUES (?,?,1,'active')",
      ).run(peer, index + 1);
      const append = db.prepare(
        "INSERT INTO messages(chat_id,platform_message_id,user_id,author_name,role,text,timestamp,purpose) VALUES (?,?,'vk:12','Имя','user','текст',?,?)",
      );
      append.run(peer, '1', period.from, 'conversation');
      append.run(peer, '2', period.from + 10, 'conversation');
      append.run(peer, '3', period.from + 30, 'service_notice');
      append.run(peer, '4', period.to, 'conversation');
      db.prepare('INSERT INTO connection_source_boundaries VALUES (?,?,1,100,0,0,0)').run(
        peer,
        index + 1,
      );
    }
    migrate(db, migrations.slice(0, 65));
    expect(recoveryStatus(db, chat, 1, period)).toMatchObject({
      conversation: 2,
      service: 1,
      excluded: { unverified: 2 },
    });
    migrate(db);
    db.prepare(
      'INSERT INTO history_retention_boundaries(chat_id,generation,cleared_through,expired_through) VALUES (?,1,0,?)',
    ).run(chat, period.from);
    expect(recoveryStatus(db, chat, 1, period)).toMatchObject({
      conversation: 2,
      service: 1,
      available: 0,
      excluded: { expired: 1, unverified: 1 },
      state: 'not_requested',
    });
    expect(recoveryStatus(db, other, 2, period)).toMatchObject({
      available: 0,
      excluded: { unverified: 2 },
    });
    expect(db.prepare('SELECT count(*) FROM recap_recovery_sources').pluck().get()).toBe(0);
  } finally {
    db.close();
  }
});
