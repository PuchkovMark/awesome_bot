import { randomInt } from 'node:crypto';
import type { Database } from 'better-sqlite3';
import type { DocumentOutput, DocumentPublication } from '../contracts/message-document';
import type { ConnectionScope } from '../contracts/index';
import type { AgentLoopSummary } from '../core/agent-loop/types';
import { lifecycleBackend } from './lifecycle-store';
import { requireInput } from './validation';

interface DocumentRequestRow {
  source_id: number;
  fingerprint: string;
  attempts_json: string | null;
  result_text: string | null;
  filename: DocumentOutput['name'] | null;
  result_bytes: Buffer | null;
  result_photo: string | null;
  send_id: number;
  attachment: string | null;
  photo_attachment: string | null;
  attempted_at: number | null;
  receipt: string | null;
}

export function documentRequestStore(storage: object, scope: ConnectionScope, jobId: number) {
  const life = lifecycleBackend(storage);
  const tx = <T>(read: (db: Database) => T) => life.transaction(scope, read);
  const select = (db: Database) =>
    db
      .prepare(
        `SELECT r.* FROM document_requests r JOIN queue_jobs j ON j.id=r.job_id
      WHERE j.chat_id=? AND j.generation=? AND j.id=? AND r.expires_at>?`,
      )
      .get(scope.chatId, scope.generation, jobId, Date.now()) as DocumentRequestRow | undefined;
  const run = (sql: string, ...params: unknown[]) =>
    tx((db) => {
      requireInput(select(db));
      db.prepare(sql).run(...params, jobId);
    });
  return {
    read: () => tx(select),
    begin(sourceId: number, fingerprint: string) {
      return tx((db) => {
        const previous = select(db);
        if (previous)
          return previous.source_id === sourceId && previous.fingerprint === fingerprint;
        // Задание должно оставаться активным, а источник принадлежать этой же беседе.
        db.prepare(
          `INSERT INTO document_requests(job_id,source_id,fingerprint,send_id,expires_at)
          SELECT j.id,m.id,?,?,? FROM queue_jobs j JOIN messages m ON m.chat_id=j.chat_id
          WHERE j.id=? AND j.chat_id=? AND j.generation=? AND j.state='running' AND m.id=?
          ON CONFLICT DO NOTHING`,
        ).run(
          fingerprint,
          randomInt(1, 0x80000000),
          Date.now() + 60 * 60_000,
          jobId,
          scope.chatId,
          scope.generation,
          sourceId,
        );
        return select(db)?.fingerprint === fingerprint;
      });
    },
    retryProcessing() {
      return tx(
        (db) =>
          !!select(db) &&
          db
            .prepare(
              'UPDATE document_requests SET processing_retries=processing_retries+1 WHERE job_id=? AND processing_retries<1',
            )
            .run(jobId).changes === 1,
      );
    },
    note(fingerprint: string) {
      return tx((db) =>
        select(db)
          ? (db
              .prepare('SELECT note FROM document_request_notes WHERE job_id=? AND fingerprint=?')
              .pluck()
              .get(jobId, fingerprint) as string | undefined)
          : undefined,
      );
    },
    remember(fingerprint: string, note: string) {
      run(
        'INSERT OR IGNORE INTO document_request_notes(fingerprint,note,job_id) VALUES(?,?,?)',
        fingerprint,
        note,
      );
    },
    usage(summary: AgentLoopSummary) {
      run('UPDATE document_requests SET attempts_json=? WHERE job_id=?', JSON.stringify(summary));
    },
    result(text: string, file?: DocumentOutput) {
      run(
        'UPDATE document_requests SET result_text=?,filename=?,result_bytes=?,result_photo=? WHERE result_text IS NULL AND job_id=?',
        text,
        file?.name ?? null,
        file ? Buffer.from(file.bytes) : null,
        file?.replyPhoto ? JSON.stringify(file.replyPhoto) : null,
      );
    },
    publication(file: DocumentOutput): DocumentPublication {
      const row = tx(select);
      requireInput(row && row.filename === file.name);
      return {
        file,
        uploaded: () => tx(select)?.attachment ?? null,
        rememberUpload(reference) {
          requireInput(/^doc-?[1-9]\d*_[1-9]\d*(?:_[A-Za-z0-9]+)?$/u.test(reference));
          run(
            'UPDATE document_requests SET attachment=coalesce(attachment,?) WHERE job_id=?',
            reference,
          );
        },
        uploadedPhoto: () => tx(select)?.photo_attachment ?? null,
        rememberPhoto(reference) {
          requireInput(/^photo-?[1-9]\d*_[1-9]\d*(?:_[A-Za-z0-9]+)?$/u.test(reference));
          run(
            'UPDATE document_requests SET photo_attachment=coalesce(photo_attachment,?) WHERE job_id=?',
            reference,
          );
        },
        part: {
          sendId: row.send_id,
          attemptedAt: row.attempted_at,
          receipt: row.receipt,
          attempted() {
            run(
              'UPDATE document_requests SET attempted_at=coalesce(attempted_at,?) WHERE job_id=?',
              Date.now(),
            );
          },
          received(messageId) {
            run(
              'UPDATE document_requests SET receipt=coalesce(receipt,?) WHERE job_id=?',
              messageId,
            );
          },
        },
      };
    },
    clear() {
      tx((db) => {
        if (select(db)) db.prepare('DELETE FROM document_requests WHERE job_id=?').run(jobId);
      });
    },
  };
}
