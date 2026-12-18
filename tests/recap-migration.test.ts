import Database from 'better-sqlite3';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { migrate, verifyMigrationHistory } from '../src/storage/migrate';
import { migrations } from '../src/storage/migrations/index';
import { storageFixture } from './helpers/storage-fixture';

test('копия до 117 остаётся совместимой с прежней схемой, отзыв удаляет и начатую сводку', async () => {
  const files = storageFixture();
  const v116 = migrations.slice(0, 116);
  const v117 = migrations.slice(0, 117);
  const db = new Database(files.path);
  try {
    db.pragma('foreign_keys=ON');
    migrate(db, v116);
    db.exec(`
      INSERT INTO chat_connections(chat_id,generation,revision,state) VALUES ('vk:1',1,0,'active');
      INSERT INTO messages(chat_id,platform_message_id,user_id,author_name,role,text,timestamp)
        VALUES ('vk:1','1','vk:2','Маша','user','Встреча в зале Б',1);
      INSERT INTO chat_summaries(chat_id,generation,level,timezone,starts_at,ends_at,fingerprint,last_id,source_count,text)
        VALUES ('vk:1',1,'fragment','UTC',0,10,'existing',1,1,'Зал Б');
      INSERT INTO chat_summary_sources(summary_id,message_id) VALUES(1,1);
    `);
    const snapshot = join(files.directory, 'before-117.sqlite');
    await db.backup(snapshot);
    migrate(db, v117);
    migrate(db, v117);
    expect(verifyMigrationHistory(db, v117)).toBe(117);
    expect(() => verifyMigrationHistory(db, v116)).toThrow();
    expect(db.prepare('SELECT text,recap_format,recap_facts FROM chat_summaries').get()).toEqual({
      text: 'Зал Б',
      recap_format: 0,
      recap_facts: null,
    });
    db.exec(`
      INSERT INTO chat_summaries(chat_id,generation,level,timezone,starts_at,ends_at,fingerprint,last_id,source_count,recap_format)
        VALUES ('vk:1',1,'fragment','UTC',0,10,'updated',1,1,1);
      INSERT INTO chat_summary_sources(summary_id,message_id) VALUES(2,1);
      INSERT INTO recap_continuations VALUES(2,2,'{"text":"Зал","facts":[]}');
      UPDATE messages SET text='Встречу отменили' WHERE id=1;
    `);
    expect(db.prepare('SELECT * FROM recap_continuations').all()).toEqual([]);
    expect(db.prepare('SELECT * FROM chat_summaries').all()).toEqual([]);
    db.exec(`
      INSERT INTO recap_usage(chat_id,generation,day,model,purpose,phase,method,calls)
        VALUES('vk:1',1,0,'hy4-flash','summary','prepare','bytes',1);
      DELETE FROM chat_connections WHERE chat_id='vk:1' AND generation=1;
    `);
    expect(db.prepare('SELECT * FROM recap_usage').all()).toEqual([]);
    expect(db.pragma('foreign_key_check')).toEqual([]);
    const previous = new Database(snapshot, { readonly: true });
    try {
      expect(verifyMigrationHistory(previous, v116)).toBe(116);
      expect(previous.prepare('SELECT text FROM chat_summaries').pluck().get()).toBe('Зал Б');
      expect(previous.pragma('quick_check', { simple: true })).toBe('ok');
    } finally {
      previous.close();
    }
  } finally {
    db.close();
    files.cleanup();
  }
});
