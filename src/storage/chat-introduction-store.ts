import { ownerServiceNotices } from './owner-service-notices';
import { randomInt } from 'node:crypto';
import type { Database } from 'better-sqlite3';
import type { ConnectionScope } from '../contracts/index';
import type { Connection } from './connection';
import type { LifecycleBackend } from './lifecycle-store';
import type { Storage } from './types';
import { requireInput, timestamp } from './validation';
export type IntroductionKind = 'introduction' | 'owner';
export type IntroductionReason = 'rights' | 'owner_closed' | 'unavailable' | 'unconfirmed';

export interface IntroductionPublication {
  readonly id: number;
  readonly kind: IntroductionKind;
  readonly state: 'existing' | 'pending' | 'sending' | 'unknown' | 'delivered' | 'cancelled';
  readonly reason: IntroductionReason | null;
  readonly text: string | null;
  readonly sendId: number | null;
  readonly attempt: number;
  readonly replayed: number;
  readonly attemptedAt: number | null;
  readonly receipt: string | null;
}
const publicationColumns =
  'id, kind, state, reason, text, send_id AS sendId, attempt, replayed, attempted_at AS attemptedAt, receipt';
export function createIntroductionStore(connection: Connection, lifecycle: LifecycleBackend) {
  function readPublication(db: Database, scope: ConnectionScope, id: number) {
    return db
      .prepare(
        `SELECT ${publicationColumns} FROM chat_introductions WHERE chat_id=? AND generation=? AND id=?`,
      )
      .get(scope.chatId, scope.generation, id) as IntroductionPublication | undefined;
  }

  return {
    publications(scope: ConnectionScope) {
      return lifecycle.transaction(
        scope,
        (db) =>
          db
            .prepare(
              `SELECT ${publicationColumns} FROM chat_introductions
        WHERE chat_id=? AND generation=? ORDER BY id`,
            )
            .all(scope.chatId, scope.generation) as IntroductionPublication[],
      );
    },
    ownerNotices(now: number, retentionDays: number, cursor: string | undefined, limit: number) {
      return connection.run((db) => ownerServiceNotices(db, now, retentionDays, cursor, limit));
    },

    ensure(scope: ConnectionScope, kind: IntroductionKind) {
      return lifecycle.transaction(scope, (db) => {
        db.prepare(
          `INSERT INTO chat_introductions(chat_id,generation,kind,state,notice_created_at)
        VALUES(?,?,?,'pending',?) ON CONFLICT(generation,kind) DO NOTHING`,
        ).run(scope.chatId, scope.generation, kind, kind === 'owner' ? Date.now() : null);
        return db
          .prepare(
            `SELECT ${publicationColumns} FROM chat_introductions WHERE chat_id=? AND generation=? AND kind=?`,
          )
          .get(scope.chatId, scope.generation, kind) as IntroductionPublication;
      });
    },
    wait(scope: ConnectionScope, id: number, reason: IntroductionReason) {
      lifecycle.transaction(scope, (db) =>
        db
          .prepare(
            `UPDATE chat_introductions SET reason=?
        WHERE chat_id=? AND generation=? AND id=? AND state='pending'`,
          )
          .run(reason, scope.chatId, scope.generation, id),
      );
    },
    cancel(scope: ConnectionScope, id: number, reason: IntroductionReason) {
      lifecycle.transaction(scope, (db) =>
        db
          .prepare(
            `UPDATE chat_introductions SET state='cancelled',reason=?
        WHERE chat_id=? AND generation=? AND id=? AND state='pending'`,
          )
          .run(reason, scope.chatId, scope.generation, id),
      );
    },
    claim(scope: ConnectionScope, id: number, text: string, now: number, replayWindowMs = 0) {
      timestamp(now);
      timestamp(replayWindowMs);
      requireInput(text.trim().length > 0);
      return lifecycle.transaction(scope, (db) => {
        const row = readPublication(db, scope, id);
        if (!row) return null;
        const replay =
          row.kind === 'introduction' &&
          row.state === 'unknown' &&
          row.replayed === 0 &&
          row.attemptedAt !== null &&
          now >= row.attemptedAt &&
          now - row.attemptedAt < replayWindowMs;
        if (row.state !== 'pending' && !replay) return null;
        db.prepare(
          `UPDATE chat_introductions SET state='sending',reason=NULL,text=coalesce(text,?),
          send_id=coalesce(send_id,?),attempt=attempt+1,attempted_at=coalesce(attempted_at,?),replayed=? WHERE id=?`,
        ).run(text, randomInt(1, 0x80000000), now, Number(replay), id);
        const replayUntil = replay ? row.attemptedAt! + replayWindowMs : undefined;
        return { ...readPublication(db, scope, id)!, replay, replayUntil };
      });
    },
    finish(
      scope: ConnectionScope,
      claim: IntroductionPublication & { readonly replay: boolean },
      outcome: 'delivered' | 'pending' | 'unknown',
      now: number,
      reason: IntroductionReason | null,
      receipt: string | null,
    ) {
      timestamp(now);
      requireInput(outcome !== 'delivered' || Boolean(receipt));
      return lifecycle.transaction(scope, (db) => {
        const row = readPublication(db, scope, claim.id);
        if (row?.state !== 'sending' || row.attempt !== claim.attempt) return false;
        const state = outcome === 'pending' && claim.replay ? 'unknown' : outcome;
        db.prepare(
          `UPDATE chat_introductions SET state=?, reason=?, receipt=?, delivered_at=?,
          text=CASE WHEN ?='pending' THEN NULL ELSE text END, send_id=CASE WHEN ?='pending' THEN NULL ELSE send_id END,
          attempted_at=CASE WHEN ?='pending' THEN NULL ELSE attempted_at END
          WHERE id=?`,
        ).run(
          state,
          reason,
          receipt,
          state === 'delivered' ? now : null,
          state,
          state,
          state,
          claim.id,
        );
        return true;
      });
    },
    recover(scope: ConnectionScope) {
      lifecycle.transaction(scope, (db) =>
        db
          .prepare(
            `UPDATE chat_introductions SET state='unknown',reason='unconfirmed'
        WHERE chat_id=? AND generation=? AND state='sending'`,
          )
          .run(scope.chatId, scope.generation),
      );
    },
    diagnostics() {
      return connection.run((db) =>
        db
          .prepare(
            `SELECT p.kind,p.state,COUNT(DISTINCT p.generation) AS connections
        FROM chat_introductions p GROUP BY p.kind,p.state ORDER BY p.kind,p.state`,
          )
          .all(),
      );
    },
    status(chatId: ConnectionScope['chatId']) {
      return connection.run((db) => {
        const connection = db
          .prepare('SELECT generation,state FROM chat_connections WHERE chat_id=?')
          .get(chatId);
        const publications = db
          .prepare(
            `SELECT kind,state,reason FROM chat_introductions
          WHERE chat_id=? ORDER BY id`,
          )
          .all(chatId);
        return { connection: connection ?? null, publications };
      });
    },
  };
}

type IntroductionStore = ReturnType<typeof createIntroductionStore>;
const stores = new WeakMap<Storage, IntroductionStore>();

export function registerIntroductionStore(storage: Storage, store: IntroductionStore) {
  stores.set(storage, store);
}

export function introductionStore(storage: Storage): IntroductionStore {
  const store = stores.get(storage);
  requireInput(store);
  return store;
}
