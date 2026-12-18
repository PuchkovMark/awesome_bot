import { createHash } from 'node:crypto';
import type { Database } from 'better-sqlite3';
import type { ConnectionScope } from '../contracts/lifecycle';
import { lifecycleBackend } from './lifecycle-store';
import type { Storage } from './types';

/** Невосстановимая выдержка или неизвестный исход запрещают повтор при новом сеансе. */
export function delegationOperationsStore(
  storage: Storage,
  scope: ConnectionScope,
  job: number,
  message: number,
) {
  const lifecycle = lifecycleBackend(storage);
  return (provider: 'serper' | 'tavily', operation: string) => {
    const key = createHash('sha256')
      .update(JSON.stringify([scope.generation, job, provider, operation]))
      .digest('hex');
    const reserved = lifecycle.transaction(
      scope,
      (db) =>
        db
          .prepare(
            `INSERT OR IGNORE INTO delegation_operations(job_id,operation_key,provider,started_at)
        SELECT id,?,?,? FROM queue_jobs j WHERE id=? AND message_id=? AND chat_id=? AND generation=?
        AND state='running' AND EXISTS (SELECT 1 FROM context_visible_messages m WHERE m.id=j.message_id AND m.chat_id=j.chat_id)`,
          )
          .run(key, provider, Date.now(), job, message, scope.chatId, scope.generation).changes ===
        1,
    );
    if (!reserved) return;
    return (credits: number) => {
      if (!Number.isSafeInteger(credits) || credits < 0) return false;
      return lifecycle.transaction(
        scope,
        (db) =>
          db
            .prepare(
              `UPDATE delegation_operations SET credits=?,settled_at=?
          WHERE job_id=? AND operation_key=? AND settled_at IS NULL`,
            )
            .run(credits, Date.now(), job, key).changes === 1,
      );
    };
  };
}

export function restoreDelegationOperations(staged: Database, newer: Database) {
  const present = (db: Database) =>
    db.prepare("SELECT 1 FROM sqlite_schema WHERE name='delegation_operations'").get();
  if (!present(staged) || !present(newer)) return;
  const insert = staged.prepare(`INSERT OR REPLACE INTO delegation_operations
    SELECT @job_id,@operation_key,@provider,@started_at,@settled_at,@credits FROM queue_jobs j
    JOIN messages m ON m.id=j.message_id
    WHERE j.id=@job_id AND j.chat_id=@chat_id AND j.generation=@generation
      AND j.message_id=@message_id AND m.platform_message_id=@platform_message_id`);
  const rows =
    newer.prepare(`SELECT d.*,j.chat_id,j.generation,j.message_id,m.platform_message_id FROM delegation_operations d
    JOIN queue_jobs j ON j.id=d.job_id JOIN messages m ON m.id=j.message_id`);
  for (const row of rows.iterate()) insert.run(row);
}
