import type { Database } from 'better-sqlite3';
import type { ConnectionScope, UserId } from '../contracts';
import { isProductBudget, marketList, type ProductDecision } from '../contracts/product-conditions';
import { historySourcesVisible } from './history-retention-store';
import { lifecycleBackend } from './lifecycle-store';
import type { Storage } from './types';

const unavailable = { kind: 'unavailable' } as const;
type Claim = ProductDecision | { kind: 'start' } | { kind: 'pending' };

function readDecision(text: string): ProductDecision {
  const value = JSON.parse(text) as ProductDecision;
  if (value.kind === 'clarify') return { kind: 'clarify' };
  if (
    value.kind !== 'allowed' ||
    (value.mode !== 'new' && value.mode !== 'continue') ||
    (value.markets !== 'all' && !marketList(value.markets)) ||
    typeof value.allowUsed !== 'boolean' ||
    (value.budget !== undefined && !isProductBudget(value.budget)) ||
    (value.position !== undefined &&
      (![1, 2, 3].includes(value.position) || value.mode !== 'continue'))
  )
    return unavailable;
  return value;
}

export function productConditionsStore(
  storage: Storage,
  scope: ConnectionScope,
  job: number,
  message: number,
  author: UserId,
) {
  const tx = <T>(operation: (db: Database) => T) =>
    lifecycleBackend(storage).transaction(scope, operation);
  function current(db: Database, previous?: number) {
    if (
      !db
        .prepare(
          `SELECT 1 FROM queue_jobs j JOIN context_visible_messages m ON m.id=j.message_id AND m.chat_id=j.chat_id
      WHERE j.id=? AND j.message_id=? AND j.chat_id=? AND j.generation=? AND j.state='running' AND m.role='user' AND m.user_id=?`,
        )
        .get(job, message, scope.chatId, scope.generation, author)
    )
      return false;
    if (
      previous !== undefined &&
      !db
        .prepare(
          `SELECT 1 FROM web_product_lists p JOIN context_visible_messages q ON q.id=p.question_id
     WHERE p.answer_id=? AND p.chat_id=? AND p.generation=? AND q.user_id=? AND p.answer_id<?`,
        )
        .get(previous, scope.chatId, scope.generation, author, message)
    )
      return false;
    return historySourcesVisible(
      db,
      scope.chatId,
      previous === undefined ? [message] : [message, previous],
    );
  }
  return {
    begin(previous?: number): Claim {
      return tx((db) => {
        if (!current(db, previous)) return unavailable;
        const claimed = db
          .prepare(
            'INSERT OR IGNORE INTO product_conditions(job_id,message_id,previous_answer) VALUES(?,?,?)',
          )
          .run(job, message, previous ?? null);
        if (claimed.changes) return { kind: 'start' } as const;
        const row = db
          .prepare(
            'SELECT decision FROM product_conditions WHERE job_id=? AND message_id=? AND previous_answer IS ?',
          )
          .get(job, message, previous ?? null) as { decision: string | null } | undefined;
        if (!row) return unavailable;
        return row.decision === null ? ({ kind: 'pending' } as const) : readDecision(row.decision);
      });
    },
    finish(value: ProductDecision, previous?: number) {
      return tx(
        (db) =>
          current(db, previous) &&
          db
            .prepare(
              'UPDATE product_conditions SET decision=? WHERE job_id=? AND message_id=? AND previous_answer IS ? AND decision IS NULL',
            )
            .run(JSON.stringify(value), job, message, previous ?? null).changes === 1,
      );
    },
  };
}
