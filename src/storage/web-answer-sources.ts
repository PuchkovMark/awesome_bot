import { createHash, randomInt } from 'node:crypto';
import type { Database } from 'better-sqlite3';
import type { ConnectionScope, UserId } from '../contracts/index';
import type { FoundPhotoPublication, PresentationImage } from '../contracts/presentation-image';
import { historySourcesVisible } from './history-retention-store';
import { lifecycleBackend } from './lifecycle-store';
import type { Storage } from './types';

export function recordWebSources(
  db: Database,
  scope: Pick<ConnectionScope, 'chatId' | 'generation'>,
  answer: string,
  question: number,
  urls: readonly string[],
) {
  const insert = db.prepare(
    `INSERT OR IGNORE INTO web_answer_sources(answer_id,question_id,chat_id,generation,url)
     SELECT id,?,?,?,? FROM messages WHERE chat_id=? AND platform_message_id=? AND role='assistant'`,
  );
  for (const url of urls.slice(0, 6))
    insert.run(question, scope.chatId, scope.generation, url, scope.chatId, answer);
}

export function readWebSources(
  storage: Storage,
  scope: ConnectionScope,
  current: number,
  author: UserId,
  reply?: string,
) {
  return lifecycleBackend(storage).transaction(scope, (db) => {
    const rows = db
      .prepare(
        `SELECT DISTINCT s.answer_id AS answer,s.question_id AS question,s.url
       FROM web_answer_sources s JOIN messages a ON a.id=s.answer_id
       JOIN messages q ON q.id=s.question_id
       WHERE s.chat_id=? AND s.generation=? AND a.id<?
       AND ((? IS NOT NULL AND a.platform_message_id=?) OR
         (? IS NULL AND q.user_id=? AND a.id=(SELECT max(id) FROM personal_visible_messages
          WHERE chat_id=? AND role='assistant' AND id<?)))
       ORDER BY s.url LIMIT 6`,
      )
      .all(
        scope.chatId,
        scope.generation,
        current,
        reply ?? null,
        reply ?? null,
        reply ?? null,
        author,
        scope.chatId,
        current,
      ) as { answer: number; question: number; url: string }[];
    if (!rows.length) return;
    const ids = [rows[0]!.answer, rows[0]!.question];
    if (!historySourcesVisible(db, scope.chatId, ids)) return;
    return { urls: rows.map(({ url }) => url), ids };
  });
}

export function webPhotoPublication(
  storage: Storage,
  scope: ConnectionScope,
  job: number,
  photos: readonly PresentationImage[],
): FoundPhotoPublication {
  const lifecycle = lifecycleBackend(storage);
  const transact = <T>(fn: (db: Database) => T) => lifecycle.transaction(scope, fn);
  const status = () =>
    transact(
      (db) =>
        db
          .prepare(
            'SELECT send_id,attachments,attempted_at,receipt FROM web_photo_publications WHERE job_id=?',
          )
          .get(job) as
          | {
              send_id: number;
              attachments: string;
              attempted_at: number | null;
              receipt: string | null;
            }
          | undefined,
    );
  transact((db) =>
    db
      .prepare(
        `INSERT OR IGNORE INTO web_photo_publications(job_id,send_id)
    SELECT id,? FROM queue_jobs WHERE id=? AND chat_id=? AND generation=?`,
      )
      .run(randomInt(1, 2_147_483_647), job, scope.chatId, scope.generation),
  );
  const sendId = status()?.send_id;
  if (!sendId) throw new Error('web_photo_publication_unavailable');
  return {
    photos,
    uploaded: (index) => (JSON.parse(status()?.attachments ?? '[]') as string[])[index] ?? null,
    rememberUpload(index, attachment) {
      transact((db) => {
        const current = db
          .prepare('SELECT attachments FROM web_photo_publications WHERE job_id=?')
          .get(job) as { attachments: string } | undefined;
        if (!current) return;
        const attachments: string[] = JSON.parse(current.attachments);
        attachments[index] = attachment;
        db.prepare('UPDATE web_photo_publications SET attachments=? WHERE job_id=?').run(
          JSON.stringify(attachments),
          job,
        );
      });
    },
    part: {
      sendId,
      get attemptedAt() {
        return status()?.attempted_at ?? null;
      },
      get receipt() {
        return status()?.receipt ?? null;
      },
      attempted() {
        transact((db) =>
          db
            .prepare(
              'UPDATE web_photo_publications SET attempted_at=coalesce(attempted_at,?) WHERE job_id=?',
            )
            .run(Date.now(), job),
        );
      },
      received(id) {
        transact((db) =>
          db.prepare('UPDATE web_photo_publications SET receipt=? WHERE job_id=?').run(id, job),
        );
      },
    },
  };
}

interface PendingPhotoAnswer {
  text: string;
  photos: readonly PresentationImage[];
  urls: readonly string[];
  persona: string;
  digest?: string;
}

export function pendingPhotoAnswer(storage: Storage, scope: ConnectionScope, job: number) {
  const life = lifecycleBackend(storage);
  function snapshot(db: Database, ids: readonly number[]) {
    if (!ids.length || !historySourcesVisible(db, scope.chatId, ids)) return;
    const rows = db
      .prepare(
        `SELECT id,platform_message_id AS platformId,user_id AS authorId,role,timestamp,text
      FROM personal_visible_messages WHERE chat_id=? AND id IN (SELECT value FROM json_each(?)) ORDER BY id`,
      )
      .all(
        scope.chatId,
        JSON.stringify(ids),
      ) as import('../contracts/recap-recovery').RecapCandidate[];
    if (rows.length !== ids.length) return;
    return { rows, digest: createHash('sha256').update(JSON.stringify(rows)).digest('hex') };
  }
  return {
    stage(answer: PendingPhotoAnswer, ids: readonly number[]) {
      return life.transaction(scope, (db) => {
        const sources = [...new Set(ids)];
        const state = snapshot(db, sources);
        if (!state || !answer.photos.length || answer.photos.length > 3) return;
        db.prepare(
          `INSERT OR IGNORE INTO pending_web_photos(job_id,expires_at,payload,sources)
          SELECT id,?,?,? FROM queue_jobs WHERE id=? AND chat_id=? AND generation=?`,
        ).run(
          Date.now() + 600000,
          JSON.stringify({ ...answer, digest: state.digest }),
          JSON.stringify(sources),
          job,
          scope.chatId,
          scope.generation,
        );
      });
    },
    read() {
      return life.transaction(scope, (db) => {
        const row = db
          .prepare(
            `SELECT p.sources,p.payload,p.expires_at,p.attempts FROM pending_web_photos p JOIN queue_jobs j ON j.id=p.job_id
          WHERE j.chat_id=? AND j.generation=? AND j.id=?`,
          )
          .get(scope.chatId, scope.generation, job) as
          { sources: string; payload: string; expires_at: number; attempts: number } | undefined;
        if (!row) return;
        const ids = JSON.parse(row.sources) as number[];
        const state = snapshot(db, ids);
        const answer = JSON.parse(row.payload) as PendingPhotoAnswer;
        if (
          !state ||
          state.digest !== answer.digest ||
          row.expires_at <= Date.now() ||
          row.attempts > 1
        )
          return 'stale' as const;
        return { answer, ids, rows: state.rows };
      });
    },
    current(ids: readonly number[], digest: string | undefined) {
      return life.transaction(
        scope,
        (db) =>
          !!digest &&
          snapshot(db, ids)?.digest === digest &&
          !!db
            .prepare(
              'SELECT 1 FROM pending_web_photos p JOIN queue_jobs q ON q.id=p.job_id WHERE p.job_id=? AND q.chat_id=? AND q.generation=? AND p.expires_at>? AND p.attempts<=1',
            )
            .get(job, scope.chatId, scope.generation, Date.now()),
      );
    },
    clear() {
      life.transaction(scope, (db) =>
        db
          .prepare(
            'DELETE FROM pending_web_photos WHERE job_id=? AND job_id IN (SELECT id FROM queue_jobs WHERE chat_id=? AND generation=?)',
          )
          .run(job, scope.chatId, scope.generation),
      );
    },
  };
}
