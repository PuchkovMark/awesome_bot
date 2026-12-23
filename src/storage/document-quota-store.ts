import {
  documentAuthorLimit as authorLimit,
  documentChatLimit as groupLimit,
} from '../contracts/message-document';
import type { Database } from 'better-sqlite3';
import type { ConnectionScope } from '../contracts';
import type { QueueWork } from './queue-types';
import { historySourcesVisible } from './history-retention-store';
import { timestamp } from './validation';

const dayMs = 24 * 60 * 60 * 1000;

export function exemptFromDocumentQuota(db: Database, scope: ConnectionScope) {
  return !!db
    .prepare('SELECT 1 FROM document_quota_exceptions WHERE chat_id=? AND generation=?')
    .get(scope.chatId, scope.generation);
}

export type DocumentQuotaAdmission =
  { readonly kind: 'ready' | 'unavailable' } | { readonly kind: 'limit'; readonly retryAt: number };

export function reserveDocumentQuota(
  db: Database,
  work: Pick<QueueWork, 'id' | 'scope' | 'route'>,
  now: number,
  phase: 'running' | 'answer' = 'running',
): DocumentQuotaAdmission {
  timestamp(now);
  const { id, scope, route } = work;
  const original = db
    .prepare(
      `SELECT m.user_id AS author,m.id AS request,r.source_id AS source,r.expires_at AS expiry
      FROM document_requests r JOIN queue_jobs q ON q.id=r.job_id
      JOIN messages m ON m.id=q.message_id AND m.chat_id=q.chat_id
      WHERE q.id=? AND q.chat_id=? AND q.generation=? AND ((?='running' AND q.state='running') OR
      (?='answer' AND q.state='terminal' AND q.outcome='completed' AND r.fingerprint LIKE 'answer:%' AND r.source_id=q.message_id))
        AND m.role='user' AND r.expires_at>?`,
    )
    .get(id, scope.chatId, scope.generation, phase, phase, now) as
    { author: string; request: number; source: number; expiry: number } | undefined;
  if (
    !route ||
    route.kind === 'initiative' ||
    !original ||
    !historySourcesVisible(db, scope.chatId, [...new Set([original.request, original.source])], now)
  )
    return { kind: 'unavailable' };
  if (db.prepare('SELECT 1 FROM document_processing_quota WHERE job_id=?').get(id))
    return { kind: 'ready' };

  // Даже без суточного предела строка нужна для допуска к запуску и защиты от повторов.
  if (!exemptFromDocumentQuota(db, scope)) {
    const retryAt = documentRetryAt(db, scope, original.author, route.isGroupChat, now);
    if (retryAt > now) return { kind: 'limit', retryAt };
  }
  db.prepare(
    `INSERT INTO document_processing_quota(job_id,chat_id,generation,user_id,held_until)
    VALUES(?,?,?,?,?)`,
  ).run(id, scope.chatId, scope.generation, original.author, original.expiry);
  return { kind: 'ready' };
}

export function documentUsage(db: Database, scope: ConnectionScope, now: number) {
  return db
    .prepare(
      `SELECT user_id AS author,coalesce(started_at+@day,held_until) AS ends
      FROM document_processing_quota
      WHERE chat_id=@chat AND generation=@generation
        AND ((started_at>@now-@day AND started_at<=@now) OR (started_at IS NULL AND held_until>@now))
      ORDER BY ends`,
    )
    .all({ day: dayMs, chat: scope.chatId, generation: scope.generation, now }) as {
    author: string;
    ends: number;
  }[];
}

function documentRetryAt(
  db: Database,
  scope: ConnectionScope,
  user: string,
  group: boolean,
  now: number,
) {
  const usage = documentUsage(db, scope, now);
  const byAuthor = usage.filter(({ author }) => author === user);
  return Math.max(
    byAuthor[byAuthor.length - authorLimit]?.ends ?? now,
    (group ? usage[usage.length - groupLimit]?.ends : undefined) ?? now,
  );
}

export function canStartDocumentProcessing(db: Database, work: QueueWork, now: number) {
  return !!db
    .prepare(
      `SELECT 1 FROM document_processing_quota a JOIN document_requests r USING(job_id)
      WHERE a.job_id=? AND a.chat_id=? AND a.generation=? AND r.expires_at>?
        AND (a.started_at IS NOT NULL OR a.held_until>?)`,
    )
    .get(work.id, work.scope.chatId, work.scope.generation, now, now);
}

export function startDocumentProcessing(db: Database, work: Pick<QueueWork, 'id'>, now: number) {
  db.prepare(
    'UPDATE document_processing_quota SET started_at=coalesce(started_at,?) WHERE job_id=?',
  ).run(now, work.id);
}

export function releaseDocumentQuota(db: Database, work: QueueWork) {
  db.prepare(
    'DELETE FROM document_processing_quota WHERE job_id=? AND chat_id=? AND generation=? AND started_at IS NULL',
  ).run(work.id, work.scope.chatId, work.scope.generation);
}

export function pruneDocumentQuota(db: Database, now: number) {
  db.prepare(
    `DELETE FROM document_processing_quota WHERE job_id IN (
      SELECT job_id FROM document_processing_quota
      WHERE started_at<=? OR (started_at IS NULL AND held_until<=?) LIMIT 250
    )`,
  ).run(now - dayMs, now);
}
