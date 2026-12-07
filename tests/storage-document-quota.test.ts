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
import type { QueueWork } from '../src/storage/queue-types';
import { storageFixture } from './helpers/storage-fixture';

const now = 1_800_000_000_000;
const day = 86_400_000;

function fixture() {
  const disk = storageFixture();
  const open = () => {
    const connected = new Database(disk.path);
    connected.pragma('foreign_keys=ON');
    return connected;
  };
  let db = open();
  migrate(db);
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
