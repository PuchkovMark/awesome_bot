import { randomInt } from 'node:crypto';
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
