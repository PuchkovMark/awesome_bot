import { createHash, randomInt } from 'node:crypto';
import type { Database } from 'better-sqlite3';
import type { ConnectionScope, UserId } from '../contracts/index';
import type {
  FoundPhotoPublication,
  PresentationImage,
  ProductSelection,
} from '../contracts/presentation-image';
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

// Повторное обращение к опубликованному описанию не требует загрузки снимков.
// undefined — обычная реплика, null — исходная ветка больше недоступна.
export function describedPhotos(storage: Storage, scope: ConnectionScope, answer: number) {
  return lifecycleBackend(storage).transaction(scope, (db) => {
    const row = db
      .prepare(
        `SELECT q.id AS question, p.reply_has_photo AS quoted,
       json_array_length(p.photo_references) AS count, parent.id AS original
       FROM context_visible_messages a
       LEFT JOIN context_visible_messages q ON q.chat_id=a.chat_id AND q.id<a.id
         AND q.platform_message_id=a.reply_to_message_id AND q.role='user' AND q.purpose='conversation'
       LEFT JOIN message_photos p ON p.chat_id=a.chat_id AND p.generation=? AND p.message_id=q.id
       LEFT JOIN context_visible_messages parent ON parent.chat_id=q.chat_id AND parent.id<q.id
         AND parent.platform_message_id=q.reply_to_message_id AND p.reply_has_photo=1
       WHERE a.chat_id=? AND a.id=? AND a.role='assistant' AND a.purpose='conversation'
         AND a.reply_to_message_id IS NOT NULL`,
      )
      .get(scope.generation, scope.chatId, answer) as
      | {
          question: number | null;
          quoted: number | null;
          count: number | null;
          original: number | null;
        }
      | undefined;
    if (!row) return;
    if (!row.question) return null;
    const sources = [answer, row.question];
    if (!row.count && row.quoted) {
      if (!row.original) return null;
      sources.push(row.original);
    }
    if (!historySourcesVisible(db, scope.chatId, sources)) return null;
    if (row.count || row.quoted) return sources;
  });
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
         (? IS NULL AND q.user_id=? AND a.id=(SELECT max(id) FROM context_visible_messages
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
    const ids = visibleWebIds(db, scope, [rows[0]!.answer], rows[0]!.question);
    if (!ids) return;
    return { urls: rows.map(({ url }) => url), ids };
  });
}

/** Включаем зависимости ответа в повторную проверку перед чтением и отправкой. */
export function visibleWebIds(
  db: Database,
  scope: ConnectionScope,
  answerIds: readonly number[],
  question: number,
) {
  const sources = db
    .prepare(
      `SELECT source_id FROM personal_answer_sources WHERE answer_id IN (SELECT value FROM json_each(?))`,
    )
    .pluck()
    .all(JSON.stringify(answerIds)) as number[];
  const ids = [...new Set([...answerIds, question, ...sources])];
  return historySourcesVisible(db, scope.chatId, ids) ? ids : undefined;
}

export function recordProductSelection(
  db: Database,
  scope: ConnectionScope,
  answer: string,
  question: number,
  selection: ProductSelection,
) {
  // Нумеруем только показанные ссылки и только после квитанции последней части.
  const parts = db
    .prepare(
      `SELECT DISTINCT m.id,m.platform_message_id,m.text
   FROM web_answer_sources w JOIN messages m ON m.id=w.answer_id
   WHERE w.chat_id=? AND w.generation=? AND w.question_id=? ORDER BY m.id`,
    )
    .all(scope.chatId, scope.generation, question) as {
    id: number;
    platform_message_id: string;
    text: string;
  }[];
  const last = parts.at(-1);
  if (
    !last ||
    last.platform_message_id !== answer ||
    !visibleWebIds(
      db,
      scope,
      parts.map((p) => p.id),
      question,
    )
  )
    return;
  const urls = new Set(
    db.prepare('SELECT url FROM web_answer_sources WHERE answer_id=?').pluck().all(last.id),
  );
  const text = parts.map((part) => part.text).join('\n');
  const shown = [
    ...new Set(
      (text.match(/https?:\/\/[^\s<>"«»]+/giu) ?? []).map((url) =>
        url.replace(/[.,;!?)\]]+$/u, ''),
      ),
    ),
  ];
  const items = shown.flatMap((url) => {
    const item = selection.items.find((c) => c.url === url);
    if (!item || !urls.has(url)) return [];
    return [
      {
        url,
        title: item.title,
        ...(item.seller && { seller: item.seller }),
        ...(item.variant && { variant: item.variant }),
        ...(item.condition && { condition: item.condition }),
        ...(item.city && { city: item.city }),
        ...(item.offerId && { offerId: item.offerId }),
        ...(item.sku && { sku: item.sku }),
      },
    ];
  });
  if (!items.length || items.length > 3 || !selection.query.trim()) return;
  const { query, city, budget, marketplace, previousAnswer, conditions } = selection;
  if (
    previousAnswer !== undefined &&
    !db
      .prepare(
        'SELECT 1 FROM web_product_lists WHERE answer_id=? AND answer_id<? AND chat_id=? AND generation=?',
      )
      .get(previousAnswer, question, scope.chatId, scope.generation)
  )
    return;
  db.prepare(
    `INSERT OR IGNORE INTO web_product_lists
    (answer_id,question_id,chat_id,generation,previous_answer,selection) VALUES(?,?,?,?,?,?)`,
  ).run(
    last.id,
    question,
    scope.chatId,
    scope.generation,
    previousAnswer ?? null,
    JSON.stringify({
      items,
      query,
      city,
      budget,
      marketplace,
      conditions: conditions && { markets: conditions.markets, allowUsed: conditions.allowUsed },
    }),
  );
}

export function readProductSelection(
  storage: Storage,
  scope: ConnectionScope,
  current: number,
  author: UserId,
  reply?: string,
) {
  return lifecycleBackend(storage).transaction(scope, (db) => {
    if (!historySourcesVisible(db, scope.chatId, [current])) return;
    // Без явного ответа только последние списки из веток автора.
    const rows = db
      .prepare(
        `SELECT p.answer_id,p.question_id,p.selection
      FROM web_product_lists p
      JOIN context_visible_messages q ON q.id=p.question_id
      JOIN context_visible_messages m ON m.id=@current AND m.role='user' AND m.chat_id=p.chat_id AND m.user_id=@author
      WHERE p.chat_id=@chat AND p.generation=@generation AND p.answer_id<@current AND q.user_id=@author
      AND ((@reply IS NOT NULL AND m.reply_to_message_id=@reply AND EXISTS (
        SELECT 1 FROM web_answer_sources w JOIN context_visible_messages a ON a.id=w.answer_id
        WHERE w.question_id=p.question_id AND a.platform_message_id=@reply))
      OR (@reply IS NULL AND m.reply_to_message_id IS NULL AND NOT EXISTS (
        SELECT 1 FROM web_product_lists n JOIN context_visible_messages u ON u.id=n.question_id
        WHERE n.previous_answer=p.answer_id AND n.answer_id<@current AND u.user_id=@author)))
      ORDER BY p.answer_id DESC LIMIT 2`,
      )
      .all({
        current,
        author,
        chat: scope.chatId,
        generation: scope.generation,
        reply: reply ?? null,
      }) as { answer_id: number; question_id: number; selection: string }[];
    const row = rows[0];
    if (!row) return;
    const parts = db
      .prepare(
        'SELECT DISTINCT answer_id FROM web_answer_sources WHERE question_id=? ORDER BY answer_id DESC',
      )
      .pluck()
      .all(row.question_id) as number[];
    if (parts[0] !== row.answer_id) return;
    const ids = visibleWebIds(db, scope, parts, row.question_id);
    if (!ids) return;
    if (rows.length > 1) return { kind: 'ambiguous' } as const;
    return {
      kind: 'found' as const,
      selection: JSON.parse(row.selection) as ProductSelection,
      ids,
    };
  });
}

// Берём только подтверждённые доставки, видимые из контекста текущего задания.
// Очередь записывает шаблон при подготовке, квитанцию — отдельно после отправки.
export function recentMemeScenes(storage: Storage, scope: ConnectionScope): string[] {
  return lifecycleBackend(storage).transaction(
    scope,
    (db) =>
      db
        .prepare(
          `SELECT p.meme_scene FROM web_photo_publications p
      JOIN queue_jobs j ON j.id=p.job_id
      JOIN context_visible_messages a ON a.chat_id=j.chat_id AND a.platform_message_id=p.receipt
      JOIN context_visible_messages q ON q.id=j.message_id AND q.chat_id=j.chat_id
      WHERE j.chat_id=? AND j.generation=? AND p.receipt IS NOT NULL AND p.meme_scene IS NOT NULL
       AND a.role='assistant' AND a.purpose='conversation' AND json_array_length(p.attachments)=1
      ORDER BY a.id DESC LIMIT 2`,
        )
        .pluck()
        .all(scope.chatId, scope.generation) as string[],
  );
}

export function webPhotoPublication(
  storage: Storage,
  scope: ConnectionScope,
  job: number,
  photos: readonly PresentationImage[],
  memeScene?: string,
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
        `INSERT OR IGNORE INTO web_photo_publications(job_id,send_id,meme_scene)
    SELECT id,?,? FROM queue_jobs WHERE id=? AND chat_id=? AND generation=?`,
      )
      .run(randomInt(1, 2_147_483_647), memeScene ?? null, job, scope.chatId, scope.generation),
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
  localMeme?: true;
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
      FROM context_visible_messages WHERE chat_id=? AND id IN (SELECT value FROM json_each(?)) ORDER BY id`,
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
