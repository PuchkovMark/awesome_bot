import type { Database } from 'better-sqlite3';
import type { ChatId } from '../contracts/identifiers';
import type { Storage } from './types';
import type { Connection } from './connection';
import { historyBounds } from './history-retention-store';
import { pendingHistory } from './participant-history';

interface Candidate {
  id: number;
  cmid: string;
  user: string;
  at: number;
}
interface Position {
  chatId: ChatId;
  generation: number;
  revision: number;
  connectionRevision: number;
  floor: number;
  cursor: number;
  failures: number;
  clearedAt: number | null;
}
export interface ActivityBatch extends Position {
  rows: Candidate[];
}
export interface ActivityConfirmation {
  confirmed: ReadonlySet<number>;
  excluded: ReadonlySet<number>;
}
const readers = new WeakMap<Storage, Connection>();
export function registerParticipantRecheck(storage: Storage, connection: Connection) {
  readers.set(storage, connection);
}

const active = `SELECT c.chat_id AS chatId,c.generation,c.revision AS connectionRevision,
  coalesce(b.revision,0) AS revision,coalesce(b.message_floor,0) AS floor,a.journal_cleared_at AS clearedAt,
  coalesce(r.last_id,0) AS cursor,coalesce(r.failures,0) AS failures
 FROM chat_connections c JOIN chats s USING(chat_id)
 JOIN participant_activity_collection a USING(chat_id,generation)
 LEFT JOIN connection_source_boundaries b USING(chat_id,generation)
 LEFT JOIN participant_history_rechecks r ON r.chat_id=c.chat_id AND r.generation=c.generation
 AND r.boundary_revision=coalesce(b.revision,0)
 WHERE c.state='active' AND s.enabled=1 AND
 (b.message_floor>0 OR EXISTS(SELECT 1 FROM recap_source_exclusions x WHERE x.chat_id=c.chat_id AND x.generation=c.generation))
 AND coalesce(r.finished,0)=0`;

function batchRows(db: Database, position: Position, now: number) {
  const { chatId, generation, revision, cursor } = position;
  const { clearedThrough: cleared, expiredThrough: expired } = historyBounds(db, chatId, now);
  return db
    .prepare(
      `SELECT id,cmid,user,timestamp AS at FROM (${pendingHistory})
    WHERE id>@cursor AND reason IS NULL ORDER BY id LIMIT 100`,
    )
    .all({ chatId, generation, revision, cursor, cleared, expired }) as Candidate[];
}
function matches(db: Database, batch: ActivityBatch) {
  const live = db
    .prepare(active + ' AND c.chat_id=? AND c.generation=?')
    .get(batch.chatId, batch.generation) as Position | undefined;
  return (
    live &&
    live.connectionRevision === batch.connectionRevision &&
    live.revision === batch.revision &&
    live.floor === batch.floor &&
    live.clearedAt === batch.clearedAt &&
    live.cursor === batch.cursor &&
    live.failures === batch.failures
  );
}

export function activityRecheckStore(storage: Storage) {
  const connection = readers.get(storage);
  if (!connection) throw Error('participant_recheck_unavailable');
  return {
    next(now: number, eligible: (id: ChatId) => boolean): ActivityBatch | undefined {
      return connection.run((db) => {
        const positions = db
          .prepare(
            active +
              ` AND coalesce(r.next_at,0)<=?
          ORDER BY coalesce(r.next_at,0),c.chat_id`,
          )
          .all(now) as Position[];
        const position = positions.find((row) => eligible(row.chatId));
        if (!position) return;
        return { ...position, rows: batchRows(db, position, now) };
      });
    },
    current(batch: ActivityBatch) {
      return connection.run((db) => !!matches(db, batch));
    },
    finish(batch: ActivityBatch, result: ActivityConfirmation | undefined, now: number) {
      return connection.run((db) =>
        db
          .transaction(() => {
            if (!matches(db, batch)) return false;
            const { chatId, generation, revision, rows } = batch;
            const live = batchRows(db, batch, now);
            // Устаревшая порция целиком отбрасывается. Сетевой вызов был вне этой транзакции.
            if (
              rows.length !== live.length ||
              live.some((row, i) => {
                const before = rows[i]!;
                return (
                  before.id !== row.id ||
                  before.cmid !== row.cmid ||
                  before.user !== row.user ||
                  before.at !== row.at
                );
              })
            )
              return false;
            const failures = result ? 0 : batch.failures + 1;
            const nextAt = now + (failures >= 3 ? 3600000 : 2000 * 2 ** failures);
            if (result) {
              const accept =
                db.prepare(`INSERT INTO participant_history_receipts(message_id,chat_id,generation,boundary_revision)
             VALUES(?,?,?,?) ON CONFLICT(message_id) DO UPDATE SET boundary_revision=excluded.boundary_revision`);
              const skip = db.prepare('INSERT INTO participant_history_missing VALUES(?,?,?,?,?)');
              const clear = db.prepare(
                'DELETE FROM participant_history_missing WHERE message_id=?',
              );
              for (const row of rows) {
                clear.run(row.id);
                if (result.confirmed.has(row.id)) accept.run(row.id, chatId, generation, revision);
                else
                  skip.run(
                    row.id,
                    chatId,
                    generation,
                    revision,
                    result.excluded.has(row.id) ? 'excluded' : 'unavailable',
                  );
              }
            }
            const cursor = result ? (rows.at(-1)?.id ?? batch.cursor) : batch.cursor;
            db.prepare(
              `INSERT INTO participant_history_rechecks(chat_id,generation,boundary_revision,last_id,next_at,failures,finished)
        VALUES(?,?,?,?,?,?,?) ON CONFLICT(chat_id,generation) DO UPDATE SET boundary_revision=excluded.boundary_revision,
        last_id=excluded.last_id,next_at=excluded.next_at,failures=excluded.failures,finished=excluded.finished`,
            ).run(
              chatId,
              generation,
              revision,
              cursor,
              nextAt,
              Math.min(3, failures),
              Number(!!result && rows.length < 100),
            );
            return true;
          })
          .immediate(),
      );
    },
  };
}
