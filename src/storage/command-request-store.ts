import type { Database } from 'better-sqlite3';
import type { ConnectionScope, UserId } from '../contracts/index';
import { lifecycleBackend } from './lifecycle-store';
import { privateNumber } from './private-context-scope';
import type { Storage } from './types';

interface Pending {
  source: number;
  action: string;
  argument: string | null;
  receipt: string;
}
const duration = 15 * 60 * 1000;
export function commandRequestStore(storage: Storage) {
  const lifecycle = lifecycleBackend(storage);
  function lookup(
    db: Database,
    scope: ConnectionScope,
    user: UserId,
    receipt: string,
    now: number,
  ) {
    return db
      .prepare(
        `SELECT r.source,r.action,r.argument,r.receipt FROM command_requests r
 JOIN context_visible_messages m ON m.id=r.source
 WHERE r.generation=? AND r.receipt=? AND r.conversation=? AND m.chat_id=? AND m.user_id=?
 AND r.consumed IS NULL AND r.expires>?`,
      )
      .get(scope.generation, receipt, privateNumber(db, scope) ?? 0, scope.chatId, user, now) as
      Pending | undefined;
  }
  return {
    open(scope: ConnectionScope, id: number, user: UserId, action: string, argument?: string) {
      return lifecycle.transaction(scope, (db) => {
        db.prepare(
          'UPDATE command_requests SET consumed=1,argument=NULL WHERE consumed IS NULL AND expires<=?',
        ).run(Date.now());
        return (
          db
            .prepare(
              `INSERT INTO command_requests(source,generation,conversation,action,argument)
 SELECT id,?,?,?,? FROM context_visible_messages WHERE id=? AND chat_id=? AND user_id=? AND role='user'
 ON CONFLICT(source) DO NOTHING`,
            )
            .run(
              scope.generation,
              privateNumber(db, scope) ?? 0,
              action,
              argument ?? null,
              id,
              scope.chatId,
              user,
            ).changes === 1
        );
      });
    },
    delivered(scope: ConnectionScope, id: number, receipt: string, now: number) {
      lifecycle.transaction(scope, (db) =>
        db
          .prepare(
            'UPDATE command_requests SET receipt=?,expires=? WHERE source=? AND generation=? AND receipt IS NULL AND consumed IS NULL',
          )
          .run(receipt, now + duration, id, scope.generation),
      );
    },
    pending(scope: ConnectionScope, user: UserId, receipt: string, now: number) {
      return lifecycle.transaction(scope, (db) => lookup(db, scope, user, receipt, now));
    },
    complete<T>(
      scope: ConnectionScope,
      request: Pending,
      user: UserId,
      now: number,
      perform: (db: Database) => T,
    ) {
      return lifecycle.transaction(scope, (db) => {
        const row = lookup(db, scope, user, request.receipt, now);
        if (
          !row ||
          row.source !== request.source ||
          row.action !== request.action ||
          row.argument !== request.argument
        )
          return;
        if (
          !db
            .prepare(
              'UPDATE command_requests SET consumed=1,argument=NULL WHERE source=? AND consumed IS NULL',
            )
            .run(row.source).changes
        )
          return;
        return perform(db);
      });
    },
  };
}
