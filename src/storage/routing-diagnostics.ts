import type { Database } from 'better-sqlite3';
import type { ConnectionScope } from '../contracts/index';
import type { RoutedAdmission } from './queue-types';
import { historyBounds } from './history-retention-store';
import type { LifecycleBackend } from './lifecycle-store';

export function recordRouting(
  lifecycle: LifecycleBackend,
  scope: ConnectionScope,
  result: RoutedAdmission,
  days: number,
  now: number,
  choice?: import('./group-choices').ChoiceObservation,
) {
  const { admission, decision } = result;
  if (admission.status !== 'not_needed' && admission.status !== 'queue_full') return;
  const reason =
    admission.status === 'queue_full'
      ? 'queue_full'
      : decision?.assessment
        ? 'assessment'
        : decision?.reason === 'not_addressed'
          ? 'not_addressed'
          : 'restricted';
  const restriction =
    reason === 'restricted' &&
    decision &&
    [
      'silent',
      'reply_other',
      'reply_unknown',
      'mention_flood',
      'forbidden',
      'invalid_input',
    ].includes(decision.reason)
      ? decision.reason
      : null;
  try {
    lifecycle.transaction(scope, (db) => {
      db.prepare(
        `INSERT OR IGNORE INTO routing_diagnostics
  (message_id,chat_id,generation,reason,received_at,expires_at,choice,restriction)
  SELECT id,chat_id,?,?,?,?,?,? FROM personal_visible_messages
  WHERE id=? AND chat_id=? AND purpose='conversation' AND role='user' AND sender_bot=0`,
      ).run(
        scope.generation,
        reason,
        now,
        now + Math.min(days, 1) * 86400000,
        choice ?? null,
        restriction,
        admission.messageId,
        scope.chatId,
      );
    });
  } catch {
    /* Журнал и решение маршрута уже сохранены. Отсутствие записи означает неизвестный исход. */
  }
}

export function readRouting(db: Database, scope: ConnectionScope, id: number, now: number) {
  const bounds = historyBounds(db, scope.chatId, now);
  return db
    .prepare(
      `SELECT d.message_id AS messageId,d.received_at AS receivedAt,
 CASE WHEN a.state='finished' THEN coalesce(a.outcome,'unavailable')
      WHEN a.state='approved' THEN 'queue_full' ELSE coalesce(d.restriction,d.reason) END AS reason,
 d.choice,a.latency_ms AS assessmentMs
 FROM routing_diagnostics d JOIN personal_visible_messages m ON m.id=d.message_id AND m.chat_id=d.chat_id
 LEFT JOIN group_reply_assessments a ON a.message_id=d.message_id AND a.chat_id=d.chat_id AND a.generation=d.generation
 WHERE d.chat_id=@chatId AND d.generation=@generation AND d.message_id=@id AND d.expires_at>@now
 AND m.id>@clearedThrough AND m.timestamp>@expiredThrough AND coalesce(a.state,'')<>'queued'
 AND EXISTS(SELECT 1 FROM chat_connections c LEFT JOIN connection_source_boundaries b USING(chat_id,generation)
   WHERE c.chat_id=@chatId AND c.generation=@generation AND c.state='active' AND @id>coalesce(b.message_floor,0))`,
    )
    .get({
      ...scope,
      id,
      now,
      clearedThrough: bounds.clearedThrough,
      expiredThrough: bounds.expiredThrough,
    }) as
    | {
        messageId: number;
        receivedAt: number;
        reason: string;
        choice: import('./group-choices').ChoiceObservation | null;
        assessmentMs: number | null;
      }
    | undefined;
}

export function pruneRouting(db: Database, now: number) {
  try {
    return db
      .prepare(
        'DELETE FROM routing_diagnostics WHERE message_id IN (SELECT message_id FROM routing_diagnostics WHERE expires_at<=? LIMIT 100)',
      )
      .run(now).changes;
  } catch {
    // Устаревшие причины в любом случае закрыты при чтении.
    return 0;
  }
}
