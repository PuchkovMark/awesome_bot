import { join } from 'node:path';
import { expect, test } from 'vitest';
import { storageFixture } from './helpers/storage-fixture';
import { scopeFor } from './helpers/connection-scope';
import { openStorage } from '../src/storage/index';
import { createSnapshot, openCandidate, openExisting } from '../src/storage/database-backup';
import { reconcileRestore } from '../src/storage/backup-history';
import { birthdayDelivery } from '../src/storage/birthday-delivery';
import { commandRequestStore } from '../src/storage/command-request-store';
import { participantRegistryStore } from '../src/storage/participant-registry';
import { birthdaySources } from '../src/storage/birthday-sources';

test('копия не возвращает старый выбор, доступ к дате или отправку после отказа', async () => {
  const files = storageFixture();
  const live = await openStorage(files.path);
  const reader = openExisting(files.path);
  const now = Date.now();
  try {
    const user = 'vk:41',
      chatId = 'vk:2000000041';
    const scope = scopeFor(live, chatId);
    await live.chats.create(scope, {
      enabled: true,
      responseMode: 'normal',
      createdAt: now - 86400000,
    });
    participantRegistryStore(live).observe(scope, {
      kind: 'membership',
      chatId,
      change: 'joined',
      timestamp: now - 100,
      subjectId: user,
      actorId: user,
      eventId: 'join',
    });
    const message = async (id: string, text: string) =>
      (
        await live.messages.append(scope, {
          userId: user,
          role: 'user',
          senderBot: false,
          text,
          timestamp: now - 1,
          chatId,
          messageId: id,
          authorName: 'Автор',
        })
      ).id;
    const request = await message('1', 'время поздравлений');
    const requests = commandRequestStore(live);
    expect(requests.open(scope, request, user, 'greetTime', '09:00')).toBe(true);
    requests.delivered(scope, request, '10', now);
    const delivery = birthdayDelivery(live);
    delivery.change(
      scope,
      user,
      { sourceChatId: chatId, messageId: 2, timestamp: now },
      { enabled: true },
      now,
    );
    const snapshot = join(files.directory, 'saved'),
      candidate = join(files.directory, 'restored');
    await createSnapshot(reader, snapshot, 'commands', now);
    const choice = birthdaySources(live);
    choice.update(scope, user, await message('3', 'не поздравляй меня'), 'birthdayOptOut');
    choice.update(scope, user, await message('4', 'скрой мой др'), 'birthdayHide');
    const part = delivery.part(
      scope,
      2026,
      20000,
      [user],
      () => true,
      4,
      () => now,
    );
    part.part.attempted();
    part.finish('unknown');
    await openCandidate(snapshot, candidate, 'commands', now + 1);
    const db = openExisting(candidate, false);
    try {
      reconcileRestore(db, reader, now + 1, 30 * 86400000);
      expect(db.prepare('SELECT count(*) FROM command_requests').pluck().get()).toBe(0);
      expect(db.prepare('SELECT enabled_at FROM birthday_schedules').pluck().get()).toBeNull();
      expect(db.prepare('SELECT hidden,skip FROM birthday_choices').get()).toEqual({
        hidden: 1,
        skip: 1,
      });
      expect(db.prepare('SELECT state FROM birthday_deliveries').pluck().get()).toBe('unknown');
      expect(db.pragma('foreign_key_check')).toEqual([]);
      expect(db.pragma('integrity_check', { simple: true })).toBe('ok');
      const explain = db
        .prepare(
          'EXPLAIN QUERY PLAN SELECT generation FROM birthday_schedules WHERE enabled_at IS NOT NULL AND next_check<=? ORDER BY next_check LIMIT 32',
        )
        .all(now);
      expect(JSON.stringify(explain)).toContain('birthdays_due');
    } finally {
      db.close();
    }
  } finally {
    reader.close();
    await live.close();
    files.cleanup();
  }
});
