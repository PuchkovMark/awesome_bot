import Database from 'better-sqlite3';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { migrate, verifyMigrationHistory } from '../src/storage/migrate';
import { migrations } from '../src/storage/migrations';
import { storageFixture } from './helpers/storage-fixture';
import { memeSceneCheck } from '../src/evals/meme-scenes';

test('выдача сцен допускает три переделки одной темы и исключает скрытые повторы', () => {
  expect(memeSceneCheck().outcome).toBe('passed');
});
test('старые квитанции не получают выдуманный шаблон, копия сохраняет подтверждённый выбор до удаления', async () => {
  const files = storageFixture();
  const db = new Database(files.path);
  try {
    db.pragma('foreign_keys=ON');
    migrate(db, migrations.slice(0, 117));
    db.exec(`INSERT INTO chat_connections(chat_id,generation,revision,state) VALUES('vk:6',1,0,'active');
   INSERT INTO messages(chat_id,platform_message_id,user_id,author_name,role,text,timestamp)
      VALUES('vk:6','3','vk:6','Тест','user','Мем',1);
   INSERT INTO queue_jobs(id,chat_id,generation,message_id,received_at,expires_at,state,outcome)
      VALUES(1,'vk:6',1,1,2,120000,'terminal','completed');
   INSERT INTO web_photo_publications(job_id,send_id,attachments,attempted_at,receipt) VALUES(1,13,'["photo-12_63"]',3,'4')`);
    migrate(db);
    migrate(db);
    expect(verifyMigrationHistory(db, migrations)).toBe(migrations.length);
    expect(db.prepare('SELECT receipt,meme_scene FROM web_photo_publications').get()).toEqual({
      receipt: '4',
      meme_scene: null,
    });
    db.exec("UPDATE web_photo_publications SET meme_scene='later'");
    const path = join(files.directory, 'copy.sqlite');
    await db.backup(path);
    const copied = new Database(path);
    try {
      copied.pragma('foreign_keys=ON');
      expect(copied.prepare('SELECT meme_scene FROM web_photo_publications').pluck().get()).toBe(
        'later',
      );
      copied.exec('DELETE FROM queue_jobs WHERE id=1');
      expect(copied.prepare('SELECT count(*) FROM web_photo_publications').pluck().get()).toBe(0);
      expect(copied.pragma('foreign_key_check')).toEqual([]);
    } finally {
      copied.close();
    }
  } finally {
    db.close();
    files.cleanup();
  }
}, 14000);
