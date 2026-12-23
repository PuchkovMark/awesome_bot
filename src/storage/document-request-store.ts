import { randomInt } from 'node:crypto';
import type { Database } from 'better-sqlite3';
import type {
  DocumentFile,
  DocumentOutput,
  DocumentPublication,
} from '../contracts/message-document';
import type { DocumentSlot } from '../documents/workspace';
import type { ConnectionScope } from '../contracts/index';
import type { AgentLoopSummary } from '../core/agent-loop/types';
import { documentSourceVisible, workspaceFor } from './document-workspace';
import { lifecycleBackend } from './lifecycle-store';
import { requireInput } from './validation';
import {
  exemptFromDocumentQuota,
  reserveDocumentQuota,
  startDocumentProcessing,
} from './document-quota-store';
import type { RouteMetadata } from './queue-types';
import { historyBounds, historySourcesVisible } from './history-retention-store';

interface DocumentRequestRow {
  source_id: number;
  message_id: number;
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

interface LocalClock {
  readonly spent: number;
  readonly started: number | null;
}

const localClockKey = 'local-processing-clock';

export function documentQuotaPolicy(
  storage: object,
  scope: ConnectionScope,
): 'standard' | 'exempt' {
  return lifecycleBackend(storage).transaction(scope, (db) =>
    exemptFromDocumentQuota(db, scope) ? 'exempt' : 'standard',
  );
}

export function documentRequestStore(storage: object, scope: ConnectionScope, jobId: number) {
  const life = lifecycleBackend(storage);
  const tx = <T>(read: (db: Database) => T) => life.transaction(scope, read);
  const select = (db: Database) => {
    const row = db
      .prepare(
        `SELECT r.*,j.message_id FROM document_requests r JOIN queue_jobs j ON j.id=r.job_id
      WHERE j.chat_id=? AND j.generation=? AND j.id=? AND r.expires_at>?`,
      )
      .get(scope.chatId, scope.generation, jobId, Date.now()) as DocumentRequestRow | undefined;
    return row && documentSourceVisible(db, scope.chatId, row.source_id, row.message_id)
      ? row
      : undefined;
  };
  // Адресная сверка даёт право на источник только этому пересказу. Обычные
  // документы, планы и остальные сообщения проверяем по общей истории.
  function answerSourcesCurrent(db: Database, ids: readonly number[], longTask: boolean) {
    if (historySourcesVisible(db, scope.chatId, ids)) return true;
    if (longTask) return false;
    const bounds = historyBounds(db, scope.chatId);
    const verified = db
      .prepare(
        `SELECT m.id FROM recap_requests q JOIN context_recap_messages m ON m.chat_id=?
        JOIN recap_recovery_sources r ON r.message_id=m.id AND r.chat_id=m.chat_id AND r.generation=?
        WHERE q.job_id=? AND q.publishing=1 AND r.outcome='confirmed'
        AND m.id<q.root_id AND m.timestamp>=q.starts_at AND m.timestamp<q.ends_at
        AND m.id>? AND m.timestamp>? AND m.id IN (SELECT value FROM json_each(?))`,
      )
      .pluck()
      .all(
        scope.chatId,
        scope.generation,
        jobId,
        bounds.clearedThrough,
        bounds.expiredThrough,
        JSON.stringify(ids),
      );
    const recovered = new Set(verified);
    return (
      recovered.size > 0 &&
      historySourcesVisible(
        db,
        scope.chatId,
        ids.filter((id) => !recovered.has(id)),
      )
    );
  }
  function unchanged(previous: DocumentRequestRow) {
    const row = tx(select);
    requireInput(
      row &&
        row.source_id === previous.source_id &&
        row.send_id === previous.send_id &&
        row.fingerprint === previous.fingerprint,
    );
  }
  function workingCopy(row: DocumentRequestRow, slot: DocumentSlot, bytes: Uint8Array) {
    const workspace = workspaceFor(storage);
    if (!workspace) return bytes;
    const job = { ...scope, jobId, sourceId: row.source_id, fingerprint: row.fingerprint };
    return workspace.copy(job, slot, bytes);
  }
  const run = (sql: string, ...params: unknown[]) =>
    tx((db) => {
      requireInput(select(db));
      db.prepare(sql).run(...params, jobId);
    });
  function readClock(db: Database): LocalClock {
    const value = db
      .prepare('SELECT note FROM document_request_notes WHERE job_id=? AND fingerprint=?')
      .pluck()
      .get(jobId, localClockKey) as string | undefined;
    return value ? (JSON.parse(value) as LocalClock) : { spent: 0, started: null };
  }
  function elapsed(clock: LocalClock, now: number) {
    return clock.spent + (clock.started === null ? 0 : Math.max(0, now - clock.started));
  }
  function saveClock(db: Database, clock: LocalClock) {
    db.prepare(
      `INSERT INTO document_request_notes(job_id,fingerprint,note) VALUES(?,?,?)
       ON CONFLICT(job_id,fingerprint) DO UPDATE SET note=excluded.note`,
    ).run(jobId, localClockKey, JSON.stringify(clock));
  }
  return {
    read: () => tx(select),
    source(file: DocumentFile, slot: 'source' | 'intermediate' = 'source'): DocumentFile {
      const row = tx(select);
      requireInput(row && !row.receipt);
      const bytes = workingCopy(row, slot, file.bytes);
      unchanged(row);
      return { name: file.name, bytes };
    },
    begin(sourceId: number, fingerprint: string, note?: { key: string; value: string }) {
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
        if (select(db)?.fingerprint !== fingerprint) return false;
        if (note)
          db.prepare(
            'INSERT INTO document_request_notes(job_id,fingerprint,note) VALUES(?,?,?)',
          ).run(jobId, note.key, note.value);
        return true;
      });
    },
    // Обычный ответ окончательно оформляется после завершения генерации, когда уже выбран адресат.
    beginAnswer(
      sourceId: number,
      fingerprint: string,
      binding: { sourceIds: readonly number[]; longTask: boolean },
    ) {
      return tx((db) => {
        if (!/^answer:[a-f0-9]{64}$/u.test(fingerprint)) return false;
        const previous = select(db);
        if (previous)
          return previous.source_id === sourceId && previous.fingerprint === fingerprint;
        const row = db
          .prepare(
            `INSERT INTO document_requests(job_id,source_id,fingerprint,send_id,expires_at)
            SELECT j.id,j.message_id,?,?,coalesce(t.upload_deadline,?)
            FROM queue_jobs j LEFT JOIN long_tasks t ON t.job_id=j.id
            WHERE j.id=? AND j.chat_id=? AND j.generation=? AND j.message_id=?
            AND j.state='terminal' AND j.outcome='completed' ON CONFLICT DO NOTHING`,
          )
          .run(
            fingerprint,
            randomInt(1, 0x80000000),
            Date.now() + 60 * 60_000,
            jobId,
            scope.chatId,
            scope.generation,
            sourceId,
          );
        if (!row.changes || !select(db)) return false;
        if (binding.longTask) {
          requireInput(historySourcesVisible(db, scope.chatId, binding.sourceIds));
          const add = db.prepare(
            'INSERT OR IGNORE INTO long_task_sources(job_id,message_id) VALUES(?,?)',
          );
          for (const id of binding.sourceIds) add.run(jobId, id);
        }
        db.prepare(
          "INSERT INTO document_request_notes(job_id,fingerprint,note) VALUES(?,'prepared-answer',?)",
        ).run(jobId, JSON.stringify(binding));
        return true;
      });
    },
    startAnswer(route: RouteMetadata) {
      return tx((db) => {
        const now = Date.now();
        if (!select(db)) return false;
        const reservation = reserveDocumentQuota(db, { id: jobId, scope, route }, now, 'answer');
        if (reservation.kind === 'limit') return 'quota_exhausted' as const;
        if (reservation.kind !== 'ready') return false;
        startDocumentProcessing(db, { id: jobId }, now);
        return true;
      });
    },
    answerBinding() {
      return tx((db) => {
        if (!select(db)?.fingerprint.startsWith('answer:')) return;
        const note = db
          .prepare(
            "SELECT note FROM document_request_notes WHERE job_id=? AND fingerprint='prepared-answer'",
          )
          .pluck()
          .get(jobId);
        if (typeof note !== 'string') return;
        const binding = JSON.parse(note) as { sourceIds: number[]; longTask: boolean };
        return {
          ...binding,
          heldForAuthor: !!db
            .prepare(
              "SELECT 1 FROM document_request_notes WHERE job_id=? AND fingerprint='author-release'",
            )
            .get(jobId),
          current: () =>
            tx(
              (live) =>
                !!select(live) && answerSourcesCurrent(live, binding.sourceIds, binding.longTask),
            ),
        };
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
    remainingLocalTime(limitMs: number, now = Date.now()) {
      return tx((db) => (select(db) ? Math.max(0, limitMs - elapsed(readClock(db), now)) : 0));
    },
    startLocalTime(limitMs: number, now = Date.now()) {
      return tx((db) => {
        if (!select(db)) return false;
        const spent = elapsed(readClock(db), now);
        if (spent >= limitMs) return false;
        saveClock(db, { spent, started: now });
        return true;
      });
    },
    finishLocalTime(durationMs: number) {
      tx((db) => {
        if (!select(db)) return;
        const clock = readClock(db);
        if (clock.started !== null)
          saveClock(db, { spent: clock.spent + durationMs, started: null });
      });
    },
    result(text: string, files: readonly DocumentOutput[]) {
      requireInput(files.length >= 1 && files.length <= 2);
      const photo = files.find((file) => file.replyPhoto)?.replyPhoto;
      const recordedRow = tx((db) => {
        const row = select(db);
        requireInput(row);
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
        return row;
      });
      // Готовность подтверждает только транзакция SQLite. Если процесс остановится
      // между ней и записью копии, publication восстановит файл из тех же байтов.
      if (recordedRow) {
        unchanged(recordedRow);
        for (const [ordinal, file] of files.entries())
          workingCopy(recordedRow, ordinal ? 'result1' : 'result0', file.bytes);
      }
    },
    publication(): DocumentPublication {
      const { row, files } = tx((db) => {
        const row = select(db);
        requireInput(row && row.result_text !== null);
        const files = db
          .prepare(
            'SELECT ordinal,filename,bytes FROM document_request_files WHERE job_id=? ORDER BY ordinal',
          )
          .all(jobId) as ResultFileRow[];
        return { row, files };
      });
      requireInput(files.length > 0 && files.every((file, index) => file.ordinal === index));
      const copies = files.map(({ ordinal, bytes }) =>
        row.receipt ? bytes : workingCopy(row, ordinal ? 'result1' : 'result0', bytes),
      );
      unchanged(row);
      // Номер работы сохраняется при пересборке. Поздняя квитанция или ссылка
      // от старой загрузки не должна попасть в новый документ с тем же jobId.
      const record = (sql: string, ...params: unknown[]) =>
        tx((db) => {
          const current = select(db);
          requireInput(current?.send_id === row.send_id && current.fingerprint === row.fingerprint);
          requireInput(db.prepare(sql).run(...params, jobId).changes === 1);
        });
      const replyPhoto = row.result_photo
        ? (JSON.parse(row.result_photo) as NonNullable<DocumentPublication['replyPhoto']>)
        : undefined;
      return {
        files: files.map(({ ordinal, filename }) => ({
          file: {
            name: filename,
            bytes: copies[ordinal]!,
            ...(ordinal === 0 && replyPhoto && { replyPhoto }),
          },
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
            record(
              'UPDATE document_request_files SET attachment=coalesce(attachment,?) WHERE ordinal=? AND job_id=?',
              reference,
              ordinal,
            );
          },
        })),
        ...(replyPhoto && { replyPhoto }),
        uploadedPhoto: () => tx(select)?.photo_attachment ?? null,
        rememberPhoto(reference) {
          requireInput(/^photo-?[1-9]\d*_[1-9]\d*(?:_[A-Za-z0-9_-]+)?$/u.test(reference));
          record(
            'UPDATE document_requests SET photo_attachment=coalesce(photo_attachment,?) WHERE job_id=?',
            reference,
          );
        },
        part: {
          sendId: row.send_id,
          attemptedAt: row.attempted_at,
          receipt: row.receipt,
          attempted() {
            record(
              `UPDATE document_requests SET attempted_at=coalesce(attempted_at,?) WHERE job_id=?
                AND NOT EXISTS (SELECT 1 FROM long_task_edits WHERE job_id=document_requests.job_id)
                AND NOT EXISTS (SELECT 1 FROM author_work_checks WHERE job_id=document_requests.job_id)
                AND NOT EXISTS (SELECT 1 FROM author_work_pauses WHERE job_id=document_requests.job_id)`,
              Date.now(),
            );
          },
          received(messageId) {
            record(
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
