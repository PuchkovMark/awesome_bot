import { randomUUID } from 'node:crypto';
import type { Database } from 'better-sqlite3';
import type { ConnectionScope } from '../contracts/index';
import { embeddingVersion } from '../embeddings/e5';
import { lifecycleBackend } from './lifecycle-store';
import { historyBounds } from './history-retention-store';
import { searchableHistoryText, visibleHistory } from './context-reader';

const batchSize = 32;
const eligible =
  'SELECT m.id FROM personal_visible_messages m WHERE ' +
  visibleHistory +
  ' AND ' +
  searchableHistoryText;
export function historyParameters(db: Database, scope: ConnectionScope) {
  const bounds = historyBounds(db, scope.chatId);
  return [scope.chatId, bounds.clearedThrough, bounds.expiredThrough] as const;
}
export interface IndexBatch {
  token: string;
  rows: { ticket: number; id: number; text: string }[];
}
export function semanticHistoryStore(storage: object) {
  const lifecycle = lifecycleBackend(storage);
  return {
    prepare(scope: ConnectionScope, reconcile = false) {
      return lifecycle.transaction(scope, (db) => {
        if (db.prepare('SELECT enabled FROM chats WHERE chat_id=?').pluck().get(scope.chatId) !== 1)
          return false;
        db.prepare('DELETE FROM semantic_history_state WHERE chat_id=? AND version<>?').run(
          scope.chatId,
          embeddingVersion,
        );
        db.prepare(
          `INSERT OR IGNORE INTO semantic_history_state(chat_id,generation,version,ceiling)
     SELECT ?,?,?,coalesce(max(id),0) FROM messages WHERE chat_id=?`,
        ).run(scope.chatId, scope.generation, embeddingVersion, scope.chatId);
        const args = historyParameters(db, scope);
        if (reconcile) {
          db.prepare(
            'DELETE FROM semantic_history_items WHERE generation=? AND NOT EXISTS (' +
              eligible +
              ' AND m.id=semantic_history_items.message_id)',
          ).run(scope.generation, ...args);
          // Возвращённые из-под ограничения реплики могут находиться позади курсора обхода.
          db.prepare(
            `INSERT OR IGNORE INTO semantic_history_items(chat_id,generation,message_id,fresh,queued_at)
       SELECT ?,?,m.id,0,? FROM personal_visible_messages m WHERE ${visibleHistory} AND ${searchableHistoryText}
       AND EXISTS (SELECT 1 FROM semantic_history_state s WHERE s.generation=? AND (m.id<=s.cursor OR m.id>s.ceiling))
       AND NOT EXISTS(SELECT 1 FROM semantic_history_items i WHERE i.generation=? AND i.message_id=m.id)`,
          ).run(
            scope.chatId,
            scope.generation,
            Date.now(),
            ...args,
            scope.generation,
            scope.generation,
          );
        }
        return true;
      });
    },
    take(scope: ConnectionScope, preferFresh: boolean, now = Date.now()): IndexBatch | null {
      return lifecycle.transaction(scope, (db) => {
        const args = historyParameters(db, scope);
        const state = db
          .prepare('SELECT cursor,ceiling FROM semantic_history_state WHERE generation=?')
          .get(scope.generation) as { cursor: number; ceiling: number } | undefined;
        if (
          !state ||
          db.prepare('SELECT enabled FROM chats WHERE chat_id=?').pluck().get(scope.chatId) !== 1
        )
          return null;
        const query =
          db.prepare(`SELECT i.ticket,i.message_id AS id,m.text,i.queued_at AS queued FROM semantic_history_items i
      JOIN personal_visible_messages m ON m.id=i.message_id WHERE i.generation=? AND i.vector IS NULL
      AND i.fresh=? AND i.deadline<=? AND ${visibleHistory} AND ${searchableHistoryText}
      ORDER BY i.queued_at,i.ticket LIMIT ?`);
        function pending(fresh: number) {
          return query.all(scope.generation, fresh, now, ...args, batchSize) as {
            ticket: number;
            id: number;
            text: string;
            queued: number;
          }[];
        }
        const fresh = pending(1);
        const due =
          fresh.length === batchSize || (fresh[0] !== undefined && fresh[0].queued + 60000 <= now);
        let rows = preferFresh && due ? fresh : pending(0);
        if (!rows.length && state.cursor < state.ceiling) {
          const ids = db
            .prepare(eligible + ' AND m.id>? AND m.id<=? ORDER BY m.id LIMIT ?')
            .pluck()
            .all(...args, state.cursor, state.ceiling, batchSize) as number[];
          const add = db.prepare(
            'INSERT OR IGNORE INTO semantic_history_items(chat_id,generation,message_id,fresh,queued_at) VALUES(?,?,?,0,?)',
          );
          for (const id of ids) add.run(scope.chatId, scope.generation, id, now);
          db.prepare('UPDATE semantic_history_state SET cursor=? WHERE generation=?').run(
            ids.length === batchSize ? ids.at(-1) : state.ceiling,
            scope.generation,
          );
          rows = pending(0);
        }
        if (!rows.length && due) rows = fresh;
        if (!rows.length) return null;
        const token = randomUUID();
        const claim = db.prepare(
          'UPDATE semantic_history_items SET claim=?,deadline=? WHERE ticket=?',
        );
        for (const row of rows) claim.run(token, now + 300000, row.ticket);
        return { token, rows };
      });
    },
    finish(scope: ConnectionScope, batch: IndexBatch, vectors: readonly Float32Array[]) {
      if (
        batch.rows.length !== vectors.length ||
        vectors.some((v) => v.length !== 384 || !v.every(Number.isFinite))
      )
        throw Error('history_model_output');
      return lifecycle.transaction(scope, (db) => {
        const args = historyParameters(db, scope);
        const put = db.prepare(
          `UPDATE semantic_history_items SET vector=?,claim=NULL,deadline=0 WHERE generation=? AND ticket=? AND claim=? AND message_id IN (${eligible} AND m.id=semantic_history_items.message_id) AND EXISTS(SELECT 1 FROM chats WHERE chat_id=? AND enabled=1)`,
        );
        batch.rows.forEach((row, i) => {
          const v = vectors[i]!;
          put.run(
            Buffer.from(v.buffer, v.byteOffset, v.byteLength),
            scope.generation,
            row.ticket,
            batch.token,
            ...args,
            scope.chatId,
          );
        });
      });
    },
    release(scope: ConnectionScope, batch: IndexBatch) {
      lifecycle.transaction(scope, (db) =>
        db
          .prepare(
            'UPDATE semantic_history_items SET claim=NULL,deadline=0 WHERE generation=? AND claim=?',
          )
          .run(scope.generation, batch.token),
      );
    },
  };
}
