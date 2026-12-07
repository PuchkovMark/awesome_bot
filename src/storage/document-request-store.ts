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
  result_photo: string | null;
  send_id: number;
  photo_attachment: string | null;
  attempted_at: number | null;
  receipt: string | null;
}

interface ResultFileRow {
  ordinal: number;
  filename: DocumentOutput['name'];
  bytes: Buffer;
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
    result(text: string, files: readonly DocumentOutput[]) {
      requireInput(files.length >= 1 && files.length <= 2);
      const photo = files.find((file) => file.replyPhoto)?.replyPhoto;
      tx((db) => {
        requireInput(select(db));
        const recorded = db
          .prepare(
            'UPDATE document_requests SET result_text=?,result_photo=? WHERE result_text IS NULL AND job_id=?',
          )
          .run(text, photo ? JSON.stringify(photo) : null, jobId);
        if (!recorded.changes) return;
        const insert = db.prepare(
          'INSERT INTO document_request_files(job_id,ordinal,filename,bytes) VALUES(?,?,?,?)',
        );
        for (const [ordinal, file] of files.entries())
          insert.run(jobId, ordinal, file.name, Buffer.from(file.bytes));
      });
    },
    publication(): DocumentPublication {
      const { row, files } = tx((db) => ({
        row: select(db),
        files: db
          .prepare(
            'SELECT ordinal,filename,bytes FROM document_request_files WHERE job_id=? ORDER BY ordinal',
          )
          .all(jobId) as ResultFileRow[],
      }));
      requireInput(row && row.result_text !== null && files.length > 0);
      return {
        files: files.map(({ ordinal, filename, bytes }) => ({
          file: { name: filename, bytes },
          uploaded: () =>
            tx((db) => {
              if (!select(db)) return null;
              return (
                (db
                  .prepare(
                    'SELECT attachment FROM document_request_files WHERE job_id=? AND ordinal=?',
                  )
                  .pluck()
                  .get(jobId, ordinal) as string | null | undefined) ?? null
              );
            }),
          rememberUpload(reference) {
            requireInput(/^doc-?[1-9]\d*_[1-9]\d*(?:_[A-Za-z0-9]+)?$/u.test(reference));
            run(
              'UPDATE document_request_files SET attachment=coalesce(attachment,?) WHERE ordinal=? AND job_id=?',
              reference,
              ordinal,
            );
          },
        })),
        ...(row.result_photo && {
          replyPhoto: JSON.parse(row.result_photo) as DocumentPublication['replyPhoto'] & object,
        }),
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
