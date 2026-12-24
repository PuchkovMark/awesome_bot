import { createHash, randomInt } from 'node:crypto';
import type { AgentLoopSummary } from '../core/agent-loop/types';
import type { ConnectionScope, PublicationPartState } from '../contracts/index';
import type { SummaryPeriod } from './chat-summary-store';
import { lifecycleBackend } from './lifecycle-store';
import { requireInput } from './validation';
import type { Database } from 'better-sqlite3';

export function recapRequestStore(storage: object, scope: ConnectionScope, job: number) {
  const life = lifecycleBackend(storage);
  const transaction = <T>(fn: (db: Database) => T) => life.transaction(scope, fn);
  const matching = `SELECT r.* FROM recap_requests r JOIN queue_jobs j ON j.id=r.job_id
    WHERE j.chat_id=? AND j.generation=? AND j.id=?`;
  const scopedJob = `SELECT job_id FROM (${matching})`;
  const params = [scope.chatId, scope.generation, job];
  const owned = (db: Database) => requireInput(!!db.prepare(matching).get(...params));
  return {
    attempts() {
      return transaction((db) => {
        const json = db
          .prepare(`SELECT attempts_json FROM (${matching})`)
          .pluck()
          .get(...params);
        return typeof json === 'string' ? (JSON.parse(json) as AgentLoopSummary) : undefined;
      });
    },
    saveAttempts(value: AgentLoopSummary) {
      transaction((db) => {
        owned(db);
        db.prepare('UPDATE recap_requests SET attempts_json=? WHERE job_id=?').run(
          JSON.stringify(value),
          job,
        );
      });
    },
    read() {
      return transaction(
        (db) =>
          db
            .prepare(
              `SELECT root_id AS root,starts_at AS "from",ends_at AS "to",timezone FROM (${matching})`,
            )
            .get(...params) as (SummaryPeriod & { root: number }) | undefined,
      );
    },
    begin(root: number, period: SummaryPeriod) {
      transaction((db) => {
        db.prepare(
          `INSERT OR IGNORE INTO recap_requests(job_id,root_id,starts_at,ends_at,timezone)
          SELECT j.id,m.id,?,?,? FROM queue_jobs j JOIN messages m ON m.chat_id=j.chat_id
          WHERE j.chat_id=? AND j.generation=? AND j.id=? AND j.state='running' AND m.id=?
            AND (m.id=j.message_id OR EXISTS (
              SELECT 1 FROM recap_clarifications c WHERE c.message_id=j.recap_prompt_id AND c.root_id=m.id
              AND c.chat_id=j.chat_id AND c.generation=j.generation))`,
        ).run(period.from, period.to, period.timezone, ...params, root);
        requireInput(!!db.prepare(matching).get(...params));
      });
    },
    note(summary: number, key: string) {
      return transaction(
        (db) =>
          db
            .prepare(
              `SELECT note FROM recap_request_notes WHERE job_id IN (${scopedJob}) AND summary_id=? AND fingerprint=?`,
            )
            .pluck()
            .get(...params, summary, key) as string | undefined,
      );
    },
    remember(summary: number, key: string, note: string, current: () => boolean) {
      transaction((db) => {
        owned(db);
        requireInput(current());
        db.prepare(
          `INSERT OR IGNORE INTO recap_request_notes
          SELECT ?,id,?,? FROM chat_summaries WHERE id=? AND chat_id=? AND generation=?`,
        ).run(job, key, note, summary, scope.chatId, scope.generation);
      });
    },
    publishing() {
      transaction((db) =>
        db
          .prepare(`UPDATE recap_requests SET publishing=1 WHERE job_id IN (${scopedJob})`)
          .run(...params),
      );
    },
    part(ordinal: number, text: string): PublicationPartState {
      const hash = createHash('sha256').update(text).digest('hex');
      return transaction((db) => {
        owned(db);
        const select = db.prepare(
          'SELECT fingerprint,send_id AS sendId,attempted_at AS attemptedAt,receipt FROM recap_request_parts WHERE job_id=? AND ordinal=?',
        );
        type Row = Pick<PublicationPartState, 'sendId' | 'attemptedAt' | 'receipt'> & {
          fingerprint: string;
        };
        db.prepare(
          'DELETE FROM recap_request_parts WHERE job_id=? AND ordinal=? AND fingerprint<>? AND attempted_at IS NULL AND receipt IS NULL',
        ).run(job, ordinal, hash);
        let row = select.get(job, ordinal) as Row | undefined;
        while (!row) {
          db.prepare(
            'INSERT OR IGNORE INTO recap_request_parts(job_id,ordinal,fingerprint,send_id) VALUES(?,?,?,?)',
          ).run(job, ordinal, hash, randomInt(1, 0x80000000));
          row = select.get(job, ordinal) as Row | undefined;
        }
        requireInput(row.fingerprint === hash);
        const sendId = row.sendId;
        return {
          ...row,
          attempted() {
            transaction((db) => {
              owned(db);
              requireInput(
                db
                  .prepare(
                    `UPDATE recap_request_parts SET attempted_at=coalesce(attempted_at,?) WHERE job_id=? AND send_id=?
                     AND NOT EXISTS(SELECT 1 FROM author_work_pauses p WHERE p.job_id=recap_request_parts.job_id)`,
                  )
                  .run(Date.now(), job, sendId).changes === 1,
              );
            });
          },
          received(messageId) {
            transaction((db) => {
              owned(db);
              requireInput(
                db
                  .prepare(
                    'UPDATE recap_request_parts SET receipt=? WHERE job_id=? AND send_id=? AND (receipt IS NULL OR receipt=?)',
                  )
                  .run(messageId, job, sendId, messageId).changes === 1,
              );
            });
          },
        };
      });
    },
    confirm(ordinal: number, receipt: string) {
      return transaction((db) => {
        owned(db);
        const changed = db
          .prepare(
            'UPDATE recap_request_parts SET confirmed=1 WHERE job_id=? AND ordinal=? AND receipt=? AND confirmed=0',
          )
          .run(job, ordinal, receipt);
        return changed.changes === 1;
      });
    },
    clear() {
      transaction((db) =>
        db.prepare(`DELETE FROM recap_requests WHERE job_id IN (${scopedJob})`).run(...params),
      );
    },
  };
}
