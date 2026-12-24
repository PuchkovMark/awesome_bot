import Database from 'better-sqlite3';
import { expect, test } from 'vitest';
import { migrate } from '../src/storage/migrate';
import { migrations } from '../src/storage/migrations/index';
import { chatIntroductions } from '../src/storage/migrations/146-chat-introductions';
import { seedLegacyNotices } from './helpers/legacy-notices';
import { storageFixture } from './helpers/storage-fixture';

const upgrade = [...migrations.slice(0, 145), chatIntroductions];

test('прежние подключения не приветствуются заново, личные отказы и работа сохранены', () => {
  const files = storageFixture();
  let db = new Database(files.path);
  try {
    migrate(db, migrations.slice(0, 143));
    seedLegacyNotices(db);
    const input = db.prepare('SELECT id,chat_id,generation,message_id,state FROM queue_jobs').all();
    migrate(db, upgrade);
    db.close();
    db = new Database(files.path);
    migrate(db, upgrade);
    expect(
      db
        .prepare(
          "SELECT generation,state,receipt FROM chat_introductions WHERE kind='introduction' ORDER BY generation",
        )
        .all(),
    ).toEqual([1, 3].map((generation) => ({ generation, state: 'existing', receipt: null })));
    expect(db.prepare("SELECT id,state FROM chat_introductions WHERE kind='owner'").get()).toEqual({
      id: 3,
      state: 'unknown',
    });
    expect(
      db.prepare('SELECT generation,version,delivered_at FROM historical_deliveries').all(),
    ).toEqual([{ generation: 1, version: 11, delivered_at: 110 }]);
    expect(
      db.prepare('SELECT id,chat_id,generation,message_id,state FROM queue_jobs').all(),
    ).toEqual(input);
    expect(
      db.prepare('SELECT user_id FROM personal_profile_choices WHERE generation=1').pluck().get(),
    ).toBe('vk:42');
    expect(
      db.prepare('SELECT user_id FROM personal_retained_denials WHERE generation=3').pluck().get(),
    ).toBe('vk:41');
    expect(
      db
        .prepare(
          "SELECT name FROM sqlite_schema WHERE sql LIKE '%disclosure_%' OR sql LIKE '%invitation_disclosure%'",
        )
        .all(),
    ).toEqual([]);
    expect(db.pragma('foreign_key_check')).toEqual([]);
    expect(db.pragma('integrity_check', { simple: true })).toBe('ok');
  } finally {
    db.close();
    files.cleanup();
  }
});

test('ошибка после удаления старых таблиц возвращает схему целиком', () => {
  const db = new Database(':memory:');
  try {
    migrate(db, migrations.slice(0, 143));
    seedLegacyNotices(db);
    const snapshot = db.prepare('SELECT * FROM disclosure_publications ORDER BY id').all();
    expect(() =>
      migrate(db, [
        ...upgrade.slice(0, -1),
        { ...chatIntroductions, sql: chatIntroductions.sql + 'SELECT * FROM absent_table;' },
      ]),
    ).toThrow();
    expect(db.prepare('SELECT * FROM disclosure_publications ORDER BY id').all()).toEqual(snapshot);
    expect(db.prepare('SELECT max(version) FROM schema_migrations').pluck().get()).toBe(143);
    expect(db.pragma('foreign_key_check')).toEqual([]);
    migrate(db, upgrade);
  } finally {
    db.close();
  }
});
