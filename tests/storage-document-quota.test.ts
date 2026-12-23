import Database from 'better-sqlite3';
import { expect, test } from 'vitest';
import type { ChatId } from '../src/contracts/index';
import {
  canStartDocumentProcessing,
  pruneDocumentQuota,
  releaseDocumentQuota,
  reserveDocumentQuota,
  startDocumentProcessing,
} from '../src/storage/document-quota-store';
import { migrate } from '../src/storage/migrate';
import { migrations } from '../src/storage/migrations/index';
import type { QueueWork } from '../src/storage/queue-types';
import { storageFixture } from './helpers/storage-fixture';

const now = 1_800_000_000_000;
const day = 86_400_000;

function fixture(previous = false) {
  const disk = storageFixture();
  const open = () => {
    const connected = new Database(disk.path);
    connected.pragma('foreign_keys=ON');
    return connected;
  };
  let db = open();
  migrate(db, previous ? migrations.slice(0, 122) : migrations);
  let count = 0;
  function job(chatId: ChatId, author: number, room = true, time = now): QueueWork {
    const generation = chatId === 'vk:1' ? 1 : 2;
    db.prepare(
      "INSERT OR IGNORE INTO chat_connections(chat_id,generation,revision,state) VALUES (?,?,0,'active')",
    ).run(chatId, generation);
    const id = Number(
      db
        .prepare(
          `INSERT INTO messages(chat_id,platform_message_id,user_id,author_name,role,text,timestamp)
         VALUES (?,?,?,'Имя','user','Преобразуй документ',?)`,
        )
        .run(chatId, String(++count), `vk:${author}`, time).lastInsertRowid,
    );
    db.prepare(
      `INSERT INTO queue_jobs(id,chat_id,generation,message_id,received_at,expires_at,state,owner)
       VALUES (?,?,?,?,?,?,'running','test')`,
    ).run(id, chatId, generation, id, time, time + 60_000);
    db.prepare(
      'INSERT INTO document_requests(job_id,source_id,fingerprint,send_id,expires_at) VALUES (?,?,?,?,?)',
    ).run(id, id, 'fixture', id, time + 60_000);
    return {
      id,
      messageId: id,
      scope: { chatId, generation } as QueueWork['scope'],
      receivedAt: time,
      route: { kind: room ? 'mention' : 'direct_message', isGroupChat: room, mode: 'normal' },
    };
  }
  return {
    get db() {
      return db;
    },
    job,
    reserve: (work: QueueWork, at = now) =>
      db.transaction(() => reserveDocumentQuota(db, work, at)).immediate(),
    start(work: QueueWork, at = now) {
      expect(canStartDocumentProcessing(db, work, at)).toBe(true);
      startDocumentProcessing(db, work, at);
    },
    restart() {
      db.close();
      db = open();
    },
    close() {
      db.close();
      disk.cleanup();
    },
  };
}

test.each([true, false])(
  'исключение действует только в выбранном подключении, группа %s',
  (room) => {
    const f = fixture(true);
    try {
      f.db.transaction(() => {
        const prior = f.db.prepare(`INSERT INTO document_processing_quota
        (job_id,chat_id,generation,user_id,held_until,started_at) VALUES(?,?,?,?,?,?)`);
        for (const chat of ['vk:1', 'vk:2'] as const) {
          for (let i = 0; i < (room ? 30 : 10); i++) {
            const author = 1 + Math.floor(i / 10);
            const work = f.job(chat, author, room);
            prior.run(work.id, chat, work.scope.generation, 'vk:' + author, now + 60_000, now);
          }
        }
      })();
      migrate(f.db);
      migrate(f.db);
      const limit = { kind: 'limit', retryAt: now + day };
      const first = f.job('vk:1', 1, room);
      expect(f.reserve(first)).toEqual(limit);
      f.db.exec("INSERT INTO document_quota_exceptions(chat_id,generation) VALUES('vk:1',1)");
      f.restart();
      expect(f.reserve(first).kind).toBe('ready');
      f.start(first);
      expect(f.reserve(first).kind).toBe('ready');
      const second = f.job('vk:1', room ? 4 : 1, room);
      expect(f.reserve(second).kind).toBe('ready');
      f.start(second);
      expect(
        f.db
          .prepare("SELECT count(*) FROM document_processing_quota WHERE chat_id='vk:1'")
          .pluck()
          .get(),
      ).toBe(room ? 32 : 12);
      expect(f.reserve(f.job('vk:2', 1, room))).toEqual(limit);
      if (room) expect(f.reserve(f.job('vk:2', 4))).toEqual(limit);
      const expired = f.job('vk:1', 1, room);
      expect(f.reserve(expired, now + 60_001).kind).toBe('unavailable');
      f.db.prepare('DELETE FROM document_requests WHERE job_id=?').run(expired.id);
      expect(f.reserve(expired).kind).toBe('unavailable');
      f.db.exec('DELETE FROM document_quota_exceptions');
      expect(f.reserve(f.job('vk:1', 1, room))).toEqual(limit);
      expect(f.db.pragma('foreign_key_check')).toEqual([]);
    } finally {
      f.close();
    }
  },
);

test('исключение не переносится при повторном подключении того же чата', () => {
  const f = fixture();
  try {
    f.db.exec(`
      INSERT INTO chat_connections(chat_id,generation,revision,state) VALUES ('vk:1',11,0,'active');
      INSERT INTO document_quota_exceptions(chat_id,generation) VALUES('vk:1',11);
      DELETE FROM chat_connections WHERE chat_id='vk:1';
    `);
    expect(f.db.prepare('SELECT * FROM document_quota_exceptions').all()).toEqual([]);
    for (let n = 0; n < 10; n++) expect(f.reserve(f.job('vk:1', 1)).kind).toBe('ready');
    expect(f.reserve(f.job('vk:1', 1)).kind).toBe('limit');
  } finally {
    f.close();
  }
});

test.each([true, false])('квота автора в подключении, групповой чат %s', (room) => {
  const f = fixture();
  try {
    for (let i = 0; i < 10; i++) {
      const work = f.job('vk:1', 1, room);
      expect(f.reserve(work)).toEqual({ kind: 'ready' });
      f.start(work);
      f.start(work, now + 1);
    }
    expect(f.reserve(f.job('vk:1', 1, room))).toEqual({ kind: 'limit', retryAt: now + day });
    expect(f.reserve(f.job('vk:2', 1, room))).toEqual({ kind: 'ready' });
    f.restart();
    expect(f.reserve(f.job('vk:1', 1, room, now + day - 1), now + day - 1)).toEqual({
      kind: 'limit',
      retryAt: now + day,
    });
    pruneDocumentQuota(f.db, now + day);
    expect(f.reserve(f.job('vk:1', 1, room, now + day), now + day)).toEqual({ kind: 'ready' });
  } finally {
    f.close();
  }
});

test('время повтора учитывает обе квоты и не раскрывает других авторов', () => {
  const f = fixture();
  try {
    f.db.transaction(() => {
      for (let i = 0; i < 30; i++) {
        const at = now + 1_000 * i;
        const work = f.job('vk:1', 1 + Math.floor(i / 10), true, at);
        expect(f.reserve(work, at).kind).toBe('ready');
        f.start(work, at);
      }
    })();
    const at = now + 30_000;
    expect(f.reserve(f.job('vk:1', 4, true, at), at)).toEqual({
      kind: 'limit',
      retryAt: now + day,
    });
    expect(f.reserve(f.job('vk:1', 3, true, at), at)).toEqual({
      kind: 'limit',
      retryAt: now + day + 20_000,
    });
  } finally {
    f.close();
  }
});

test('последнее свободное место резервируется одной заявкой и освобождается при отказе до запуска', () => {
  const f = fixture();
  try {
    for (let i = 0; i < 29; i++) {
      const work = f.job('vk:1', Math.floor(i / 10) + 1);
      expect(f.reserve(work)).toEqual({ kind: 'ready' });
      f.start(work);
    }
    const first = f.job('vk:1', 4);
    const second = f.job('vk:1', 5);
    expect(f.reserve(first)).toEqual({ kind: 'ready' });
    expect(f.reserve(second)).toEqual({ kind: 'limit', retryAt: now + 60_000 });
    releaseDocumentQuota(f.db, first);
    expect(f.reserve(second)).toEqual({ kind: 'ready' });
    f.start(second);
    expect(f.reserve(second)).toEqual({ kind: 'ready' });
    f.db.prepare('DELETE FROM document_requests WHERE job_id=?').run(second.id);
    const stopped = f.job('vk:1', 4);
    expect(f.reserve(stopped)).toEqual({ kind: 'limit', retryAt: now + day });
    expect(f.reserve(f.job('vk:1', 1))).toEqual({ kind: 'limit', retryAt: now + day });
  } finally {
    f.close();
  }
});
