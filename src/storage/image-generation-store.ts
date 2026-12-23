import { storeDrawing, failDrawing } from './drawing-archive';
import { startGeneratorUsage, finishGeneratorUsage } from './media-token-store';
import { randomInt } from 'node:crypto';
import type { Database } from 'better-sqlite3';
import type { ConnectionScope } from '../contracts/index';
import {
  imageAuthorLimit as authorLimit,
  imageChatLimit as chatLimit,
  imageBudgetWindowMs,
  type GeneratedPhotoPublication,
} from '../contracts/image-generation';
import type { PresentationImage } from '../contracts/presentation-image';
import { lifecycleBackend } from './lifecycle-store';
import { historySourcesVisible } from './history-retention-store';
import { requireInput } from './validation';

const day = imageBudgetWindowMs;
const hour = 60 * 60 * 1000;

interface ImageRequest {
  readonly job_id: number;
  readonly material_id: number;
  readonly slots: string;
  readonly standalone: number;
  readonly send_id: number;
  readonly attachment: string | null;
  readonly caption: string | null;
  readonly vk_attempted_at: number | null;
  readonly receipt: string | null;
  readonly expires_at: number;
}
interface Usage {
  readonly user_id: string;
  readonly ends_at: number;
}
export function imageUsage(db: Database, scope: ConnectionScope, now: number) {
  return db
    .prepare(
      `SELECT a.user_id,
          CASE WHEN attempted_at IS NOT NULL THEN attempted_at+@day ELSE r.expires_at END AS ends_at
          FROM image_generation_attempts a LEFT JOIN image_generation_requests r ON r.job_id=a.job_id
          WHERE a.chat_id=@chat AND a.generation=@generation AND coalesce(attempted_at,held_at)>@now-@day
          AND (attempted_at>@now-@day OR (a.state='reserved' AND r.expires_at>@now))
          ORDER BY ends_at`,
    )
    .all({ day, now, chat: scope.chatId, generation: scope.generation }) as Usage[];
}
export function imageQuotaOverview(
  storage: object,
  scope: ConnectionScope,
  group: boolean,
  now: number,
) {
  return lifecycleBackend(storage).transaction(scope, (db) => {
    const limit = group ? chatLimit : authorLimit;
    const latest = db
      .prepare(
        'SELECT reason,at FROM chat_image_limit_notices WHERE chat_id=? AND generation=? AND at>? AND at<=?',
      )
      .get(scope.chatId, scope.generation, now - day, now) as
      { reason: 'author' | 'chat' | 'both'; at: number } | undefined;
    return {
      limit,
      authorLimit,
      remaining: Math.max(0, limit - imageUsage(db, scope, now).length),
      decline: latest ?? null,
    };
  });
}
export type ImageReserve =
  | { readonly kind: 'ready' | 'unavailable' | 'too_many' }
  | { readonly kind: 'limit'; readonly available: number; readonly retryAt: number };
type Slot =
  | { readonly kind: 'ready'; readonly photo: PresentationImage }
  | { readonly kind: 'reserved' | 'rejected' | 'unknown' | 'unavailable' };

export function imageGenerationStore(storage: object, scope: ConnectionScope, jobId: number) {
  const life = lifecycleBackend(storage);
  const tx = <T>(read: (db: Database) => T) => life.transaction(scope, read);
  function read(db: Database, now = Date.now()): ImageRequest | undefined {
    return db
      .prepare(
        `SELECT r.* FROM image_generation_requests r JOIN queue_jobs q ON q.id=r.job_id
      WHERE r.job_id=? AND q.chat_id=? AND q.generation=? AND r.expires_at>?`,
      )
      .get(jobId, scope.chatId, scope.generation, now) as ImageRequest | undefined;
  }
  function mutate(sql: string, ...params: unknown[]) {
    return tx((db) => {
      requireInput(read(db));
      return db.prepare(sql).run(...params, jobId).changes;
    });
  }
  return {
    read: () => tx(read),
    reserve(
      ordinals: readonly number[],
      material: number,
      standalone: boolean,
      now = Date.now(),
    ): ImageReserve {
      if (
        !ordinals.length ||
        new Set(ordinals).size !== ordinals.length ||
        !ordinals.every((ordinal) => Number.isSafeInteger(ordinal) && ordinal >= 0)
      )
        return { kind: 'unavailable' };
      if (ordinals.length > authorLimit) return { kind: 'too_many' };
      const slots = JSON.stringify([...ordinals].sort((a, b) => a - b));
      return tx((db) => {
        const original = db
          .prepare(
            `SELECT m.user_id AS author,q.route_group AS room,m.id AS source
          FROM queue_jobs q JOIN messages m ON m.id=q.message_id AND m.chat_id=q.chat_id
          WHERE q.id=? AND q.chat_id=? AND q.generation=? AND q.state='running'
          AND q.route_kind IS NOT NULL AND q.route_kind<>'initiative' AND m.role='user'`,
          )
          .get(jobId, scope.chatId, scope.generation) as
          { author: string; room: number; source: number } | undefined;
        if (
          !original ||
          !historySourcesVisible(db, scope.chatId, [...new Set([original.source, material])])
        )
          return { kind: 'unavailable' };
        const previous = read(db, now);
        if (previous)
          return {
            kind:
              previous.slots === slots &&
              previous.material_id === material &&
              Boolean(previous.standalone) === standalone
                ? 'ready'
                : 'unavailable',
          };
        const usage = imageUsage(db, scope, now);
        const author = usage.filter(({ user_id }) => user_id === original.author);
        const available = Math.max(
          0,
          Math.min(
            authorLimit - author.length,
            original.room ? chatLimit - usage.length : authorLimit,
          ),
        );
        if (available < ordinals.length) {
          const ends = (rows: Usage[], limit: number) =>
            rows[rows.length + ordinals.length - limit - 1]?.ends_at ?? now;
          const byAuthor = ordinals.length > authorLimit - author.length;
          const byChat = original.room && ordinals.length > chatLimit - usage.length;
          const reason = byAuthor && byChat ? 'both' : byChat ? 'chat' : 'author';
          db.prepare(
            `INSERT INTO chat_image_limit_notices VALUES (?,?,?,?) ON CONFLICT(chat_id,generation)
            DO UPDATE SET at=excluded.at,reason=excluded.reason`,
          ).run(scope.chatId, scope.generation, now, reason);
          return {
            kind: 'limit',
            available,
            retryAt: Math.max(
              ends(author, authorLimit),
              original.room ? ends(usage, chatLimit) : now,
            ),
          };
        }
        const created = db
          .prepare(
            `INSERT INTO image_generation_requests
          (job_id,material_id,slots,standalone,expires_at,send_id) VALUES(?,?,?,?,?,?)
          ON CONFLICT DO NOTHING`,
          )
          .run(jobId, material, slots, Number(standalone), now + hour, randomInt(1, 0x80000000));
        if (!created.changes) return { kind: 'unavailable' };
        const add = db.prepare(`INSERT INTO image_generation_attempts
          (job_id,chat_id,generation,user_id,ordinal,held_at,state) VALUES(?,?,?,?,?,?,'reserved')`);
        for (const ordinal of ordinals)
          add.run(jobId, scope.chatId, scope.generation, original.author, ordinal, now);
        return { kind: 'ready' };
      });
    },
    slot(ordinal: number): Slot {
      return tx((db) => {
        if (!read(db)) return { kind: 'unavailable' };
        const row = db
          .prepare('SELECT state,photo FROM image_generation_attempts WHERE job_id=? AND ordinal=?')
          .get(jobId, ordinal) as { state: string; photo: string | null } | undefined;
        if (row?.state === 'ready' && row.photo)
          return { kind: 'ready', photo: JSON.parse(row.photo) as PresentationImage };
        if (row?.state === 'rejected' || row?.state === 'reserved') return { kind: row.state };
        return { kind: row?.state === 'attempted' ? 'unknown' : 'unavailable' };
      });
    },
    attempt(ordinal: number) {
      return tx((db) => {
        const now = Date.now();
        const request = read(db, now);
        if (
          !request ||
          !db
            .prepare(
              "UPDATE image_generation_attempts SET attempted_at=?,state='attempted' WHERE ordinal=? AND state='reserved' AND job_id=?",
            )
            .run(now, ordinal, jobId).changes
        )
          return false;
        startGeneratorUsage(
          db,
          scope,
          jobId,
          ordinal,
          now,
          request.standalone ? 'answer' : 'slide',
        );
        return true;
      });
    },
    rejected(ordinal: number) {
      tx((db) => {
        if (!read(db)) return;
        if (
          db
            .prepare(
              "UPDATE image_generation_attempts SET state='rejected',attempted_at=NULL WHERE ordinal=? AND state='attempted' AND job_id=?",
            )
            .run(ordinal, jobId).changes
        )
          finishGeneratorUsage(db, scope, jobId, ordinal, undefined, undefined, 'failed');
      });
    },
    observeResult(
      ordinal: number,
      result: Awaited<ReturnType<import('../contracts/image-generation').GenerateImage>>,
    ) {
      if (result.kind === 'unknown') return;
      tx((db) =>
        finishGeneratorUsage(
          db,
          scope,
          jobId,
          ordinal,
          result.kind === 'ready' ? result.inputTokens : undefined,
          result.kind === 'ready' ? result.outputTokens : undefined,
          result.kind === 'ready' ? 'ready' : 'failed',
        ),
      );
    },
    remember(
      ordinal: number,
      photo: PresentationImage,
      inputTokens?: number,
      outputTokens?: number,
    ) {
      tx((db) => {
        if (!read(db)) return;
        if (
          db
            .prepare(
              "UPDATE image_generation_attempts SET state='ready',photo=?,input_tokens=?,output_tokens=? WHERE ordinal=? AND state='attempted' AND job_id=?",
            )
            .run(JSON.stringify(photo), inputTokens ?? null, outputTokens ?? null, ordinal, jobId)
            .changes
        )
          finishGeneratorUsage(db, scope, jobId, ordinal, inputTokens, outputTokens);
      });
    },
    archive(photo: PresentationImage, edit: boolean, now = Date.now()) {
      try {
        return tx((db) => storeDrawing(db, scope, jobId, photo, edit, now));
      } catch {
        // Готовые байты и квота зафиксированы отдельно. Не повторяем платный заказ.
        return false;
      }
    },
    failedDelivery() {
      tx((db) => {
        const row = db
          .prepare(
            'SELECT message_id AS id FROM queue_jobs WHERE id=? AND chat_id=? AND generation=?',
          )
          .get(jobId, scope.chatId, scope.generation) as { id: number } | undefined;
        if (row) failDrawing(db, scope, row.id);
      });
    },
    rememberCaption(text: string) {
      mutate(
        'UPDATE image_generation_requests SET caption=coalesce(caption,?) WHERE job_id=?',
        text,
      );
    },
    publication(photo: PresentationImage): GeneratedPhotoPublication {
      mutate('UPDATE image_generation_requests SET publishing=1 WHERE standalone=1 AND job_id=?');
      const row = tx(read);
      requireInput(row?.standalone === 1);
      return {
        photo,
        uploaded: () => tx(read)?.attachment ?? null,
        rememberUpload(attachment) {
          requireInput(/^photo-?[1-9]\d*_[1-9]\d*(?:_[A-Za-z0-9_-]+)?$/u.test(attachment));
          mutate(
            'UPDATE image_generation_requests SET attachment=coalesce(attachment,?) WHERE job_id=?',
            attachment,
          );
        },
        part: {
          sendId: row.send_id,
          attemptedAt: row.vk_attempted_at,
          receipt: row.receipt,
          attempted() {
            mutate(
              'UPDATE image_generation_requests SET vk_attempted_at=coalesce(vk_attempted_at,?) WHERE job_id=?',
              Date.now(),
            );
          },
          received(receipt) {
            mutate(
              'UPDATE image_generation_requests SET receipt=coalesce(receipt,?) WHERE job_id=?',
              receipt,
            );
          },
        },
      };
    },
    clear() {
      tx((db) => {
        if (read(db)) db.prepare('DELETE FROM image_generation_requests WHERE job_id=?').run(jobId);
      });
    },
  };
}
