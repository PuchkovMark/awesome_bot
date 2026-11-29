import Database from 'better-sqlite3';
import { expect, test } from 'vitest';
import { migrate } from '../src/storage/migrate';
import { migrations } from '../src/storage/migrations/index';
import { recoveryPeriods, recoveryStatus } from '../src/storage/recap-recovery-store';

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
