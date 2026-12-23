import Database from 'better-sqlite3';
import { expect, test } from 'vitest';
import { migrate } from '../src/storage/migrate';
import { migrations } from '../src/storage/migrations/index';
import { reconcileRestoredWork } from '../src/storage/restore-work';

test('после перехода с версии 135 копия не возвращает выдачу, остановленную до или после снимка', () => {
  const live = new Database(':memory:');
  const now = Date.now();
  try {
    migrate(
      live,
      migrations.filter((m) => m.version <= 135),
    );
    live.exec(
      "INSERT INTO chat_connections(chat_id,generation,revision,state) VALUES ('vk:2',1,0,'active')",
    );
    for (let id = 1; id <= 5; id++) {
      live
        .prepare(
          `INSERT INTO messages(id,chat_id,platform_message_id,user_id,author_name,role,text,timestamp)
      VALUES (?,'vk:2',?,'vk:2','Автор','user','Задание',?)`,
        )
        .run(id, String(id), now);
      live
        .prepare(
          `INSERT INTO queue_jobs(id,chat_id,generation,message_id,received_at,expires_at,state)
      VALUES (?,'vk:2',1,?,?,?,'queued')`,
        )
        .run(id, id, now, now + 60000);
    }
    migrate(live);
    expect(
      live.prepare('SELECT count(*) FROM queue_jobs WHERE author_revision=0').pluck().get(),
    ).toBe(5);
    const pause = live.prepare('INSERT INTO author_work_pauses(job_id,until_at) VALUES(?,?)');
    pause.run(1, now + 60000);
    const staged = new Database(live.serialize());
    try {
      live.exec('DELETE FROM author_work_pauses WHERE job_id=1');
      pause.run(2, now + 60000);
      live.exec('INSERT INTO author_work_checks(reply_job,job_id) VALUES(5,4)');
      reconcileRestoredWork(staged, live, now + 1);
      expect(
        staged.prepare("SELECT id FROM queue_jobs WHERE state='queued' ORDER BY id").pluck().all(),
      ).toEqual([3]);
      expect(staged.prepare('SELECT count(*) FROM author_work_pauses').pluck().get()).toBe(0);
      expect(staged.pragma('foreign_key_check')).toEqual([]);
    } finally {
      staged.close();
    }
  } finally {
    live.close();
  }
});
