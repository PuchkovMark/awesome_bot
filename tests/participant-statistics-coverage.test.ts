import Database from 'better-sqlite3';
import { expect, test } from 'vitest';
import { migrate, verifyMigrationHistory } from '../src/storage/migrate';
import { migrations } from '../src/storage/migrations/index';
import { activityMessages, pendingHistory } from '../src/storage/participant-history';

test('после миграции сверенные исключения входят только в счёт, прежние подтверждения зависят от границы', () => {
  const db = new Database(':memory:');
  try {
    db.pragma('foreign_keys=ON');
    migrate(db, migrations.slice(0, 130));
    const chatId = 'vk:2000000004';
    const args = { chatId, generation: 1, revision: 7, cleared: 0, expired: 0, through: 5000 };
    db.exec(`
      INSERT INTO chat_connections(chat_id,generation,revision,state) VALUES ('${chatId}',1,4,'active');
      INSERT INTO chats(chat_id,enabled,created_at,response_mode,timezone) VALUES ('${chatId}',1,1,'normal','UTC');
      INSERT OR IGNORE INTO chat_metrics_collection SELECT chat_id,generation,1 FROM chat_connections;
      INSERT INTO connection_source_boundaries VALUES ('${chatId}',1,7,26896,0,0,0);
      WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<33964)
      INSERT INTO messages(chat_id,platform_message_id,user_id,author_name,role,text,timestamp,sender_bot)
      SELECT '${chatId}',cast(n as text),'vk:71','Тёзка','user','только для проверки',3000,0 FROM seq;
      INSERT INTO recap_source_exclusions SELECT id,chat_id,1 FROM messages WHERE id BETWEEN 26681 AND 26769;
      INSERT INTO participant_history_receipts SELECT id,chat_id,1,7 FROM messages WHERE id<=26680;
    `);
    migrate(db);
    expect(verifyMigrationHistory(db, migrations)).toBe(migrations.at(-1)!.version);
    const total = () =>
      db
        .prepare(`WITH ${activityMessages} SELECT count(*) FROM activity_messages`)
        .pluck()
        .get(args);
    const pending = () =>
      db.prepare(`SELECT count(*) FROM (${pendingHistory}) WHERE reason IS NULL`).pluck().get(args);
    expect(total()).toBe(33748);
    expect(pending()).toBe(216);
    db.exec(`
      INSERT OR IGNORE INTO participant_history_receipts SELECT id,chat_id,1,7 FROM messages WHERE id<=26769;
      INSERT INTO participant_history_missing SELECT id,chat_id,1,7,'unavailable' FROM messages WHERE id BETWEEN 26770 AND 26896;
    `);
    expect(total()).toBe(33837);
    expect(pending()).toBe(0);
    expect(
      db
        .prepare('SELECT count(*) FROM recap_visible_messages WHERE id BETWEEN 26681 AND 26769')
        .pluck()
        .get(),
    ).toBe(0);
    db.exec('UPDATE connection_source_boundaries SET revision=8');
    expect(total()).toBe(7068);
    expect(
      db
        .prepare(`SELECT count(*) FROM (${pendingHistory}) WHERE reason IS NULL`)
        .pluck()
        .get({ ...args, revision: 8 }),
    ).toBe(26896);
    db.exec('DELETE FROM messages WHERE id=26770');
    expect(db.prepare('SELECT count(*) FROM participant_history_missing').pluck().get()).toBe(126);
  } finally {
    db.close();
  }
}, 90000);
