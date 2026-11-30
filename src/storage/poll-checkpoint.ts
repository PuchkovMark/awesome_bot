import type { Database } from 'better-sqlite3';
import type { PollCheckpoint } from '../contracts/index';
import { StorageError } from './errors';
import { requireInput, string } from './validation';

interface Checkpoint {
  stream: string;
  position: string | null;
  revision: number;
}

function markConnections(db: Database, platform: string) {
  const prefix = platform + ':';
  db.prepare(
    `INSERT INTO connection_poll_gaps(chat_id,generation)
     SELECT chat_id,generation FROM chat_connections WHERE established=1 AND substr(chat_id,1,?)=?
     ON CONFLICT(chat_id) DO NOTHING`,
  ).run(prefix.length, prefix);
}

export function openPollCheckpoint(
  ownedTransaction: <T>(operation: (db: Database) => T) => T,
  platform: string,
  stream: string,
): PollCheckpoint {
  string(platform, true);
  requireInput(/^[a-z][a-z0-9_-]*$/u.test(platform));
  string(stream, true);
  function read(db: Database) {
    return db
      .prepare(
        'SELECT stream_id AS stream,position,revision FROM poll_checkpoints WHERE platform=?',
      )
      .get(platform) as Checkpoint | undefined;
  }
  let state = ownedTransaction((db) => {
    const row = read(db);
    if (row?.stream === stream) {
      if (row.position === null) markConnections(db, platform);
      return row;
    }
    markConnections(db, platform);
    return db
      .prepare(
        `INSERT INTO poll_checkpoints VALUES (?,?,NULL,0)
         ON CONFLICT(platform) DO UPDATE SET stream_id=excluded.stream_id,position=NULL,revision=revision+1
         RETURNING stream_id AS stream,position,revision`,
      )
      .get(platform, stream) as Checkpoint;
  });
  function current(db: Database) {
    const row = read(db);
    if (row?.stream !== stream || row.revision !== state.revision)
      throw new StorageError('stale_scope');
    return row;
  }
  function save(position: string | null, gap: boolean) {
    state = ownedTransaction((db) => {
      const row = current(db);
      if (gap) markConnections(db, platform);
      if (row.position === position) return row;
      db.prepare('UPDATE poll_checkpoints SET position=?,revision=revision+1 WHERE platform=?').run(
        position,
        platform,
      );
      return { ...row, position, revision: row.revision + 1 };
    });
  }
  return {
    get position() {
      return ownedTransaction(current).position;
    },
    acceptPage(position) {
      string(position, true);
      save(position, false);
    },
    recordGap(startPosition) {
      if (startPosition !== undefined) string(startPosition, true);
      save(startPosition ?? null, true);
    },
  };
}
