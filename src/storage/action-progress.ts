import type { ConnectionScope, UserId } from '../contracts/index';
import type { Storage } from './types';
import { historySourcesVisible } from './history-retention-store';
import { lifecycleBackend } from './lifecycle-store';
import { traceBackend } from './trace-store';

export function actionProgress(
  storage: Storage,
  scope: ConnectionScope,
  request: number,
  author: UserId,
  selected?: number,
  includeCurrent = false,
) {
  return lifecycleBackend(storage).transaction(scope, (db) => {
    const readMessage = (id: number) =>
      db
        .prepare(
          'SELECT id,role,user_id,platform_message_id,reply_to_message_id FROM personal_visible_messages WHERE chat_id=? AND id=?',
        )
        .get(scope.chatId, id) as
        | {
            id: number;
            role: string;
            user_id: UserId;
            platform_message_id: string;
            reply_to_message_id: string | null;
          }
        | undefined;
    const sourceIds = [request];
    let input = includeCurrent ? request : selected;
    if (input !== undefined) {
      const selectedMessage = readMessage(input);
      if (!selectedMessage) return;
      sourceIds.push(input);
      if (selectedMessage.role === 'assistant') {
        input = db
          .prepare(
            "SELECT id FROM personal_visible_messages WHERE chat_id=? AND platform_message_id=? AND role='user'",
          )
          .pluck()
          .get(scope.chatId, selectedMessage.reply_to_message_id) as number | undefined;
        if (!input) return;
      }
    } else {
      input = db
        .prepare(
          `SELECT j.message_id FROM queue_jobs j JOIN personal_visible_messages m ON m.id=j.message_id
        WHERE j.chat_id=? AND j.generation=? AND m.user_id=? AND m.role='user' AND m.id<? ORDER BY m.id DESC LIMIT 1`,
        )
        .pluck()
        .get(scope.chatId, scope.generation, author, request) as number | undefined;
    }
    if (!input) return;
    const message = readMessage(input);
    if (!message || message.role !== 'user') return;
    sourceIds.push(input);
    const visibleIds = [...new Set(sourceIds)];
    if (!historySourcesVisible(db, scope.chatId, visibleIds)) return;
    const job = db
      .prepare('SELECT id FROM queue_jobs WHERE chat_id=? AND generation=? AND message_id=?')
      .pluck()
      .get(scope.chatId, scope.generation, input) as number | undefined;
    const trace = job && traceBackend(storage).get(scope, job)?.payload;
    const groupState = db
      .prepare(
        `SELECT r.state FROM group_reminder_inputs i JOIN group_reminders r ON r.id=i.reminder_id
      WHERE i.chat_id=? AND i.generation=? AND i.event=? AND r.author_id=?`,
      )
      .pluck()
      .get(scope.chatId, scope.generation, message.platform_message_id, message.user_id);
    const privateState =
      message.user_id === author
        ? (db
            .prepare(
              `SELECT r.state,r.confirmation FROM personal_reminder_inputs i JOIN personal_reminders r ON r.id=i.reminder_id AND r.chat_id=i.target_chat_id AND r.generation=i.target_generation
      WHERE i.source_chat_id=? AND i.source_generation=? AND i.event_id=? AND i.target_chat_id=?`,
            )
            .get(scope.chatId, scope.generation, message.platform_message_id, author) as
            { state: string; confirmation: 'delivered' | 'pending' | 'unknown' } | undefined)
        : undefined;
    const counts = job
      ? (db
          .prepare('SELECT attempted_at,receipt FROM web_photo_publications WHERE job_id=?')
          .get(job) as { attempted_at: number | null; receipt: string | null } | undefined)
      : undefined;
    const drawing =
      job &&
      (db
        .prepare(
          `SELECT i.vk_attempted_at AS attempted, i.receipt,
      a.state FROM image_generation_requests i LEFT JOIN image_generation_attempts a ON a.job_id=i.job_id
      WHERE i.job_id=? ORDER BY a.ordinal DESC LIMIT 1`,
        )
        .get(job) as
        { attempted: number | null; receipt: string | null; state: string | null } | undefined);
    const document =
      job &&
      (db
        .prepare(
          `SELECT attempted_at AS attempted, receipt, result_text IS NOT NULL AS prepared
      FROM document_requests WHERE job_id=?`,
        )
        .get(job) as
        { attempted: number | null; receipt: string | null; prepared: number } | undefined);
    const media = trace
      ? trace.media?.map(({ operation, source, outcome }) => ({ operation, source, outcome }))
      : undefined;
    const status = {
      ...(groupState ? { groupReminder: String(groupState) } : {}),
      ...(privateState ? { personalReminder: privateState.state, audience: 'personal' } : {}),
      ...(counts && {
        foundPhoto: counts.receipt ? 'delivered' : counts.attempted_at ? 'unconfirmed' : 'prepared',
      }),
      ...(drawing && {
        imageGeneration: drawing.state ?? 'pending',
        imageDelivery: drawing.receipt
          ? 'delivered'
          : drawing.attempted
            ? 'unconfirmed'
            : 'pending',
      }),
      ...(document && {
        document: document.receipt
          ? 'delivered'
          : document.attempted
            ? 'unconfirmed'
            : document.prepared
              ? 'prepared'
              : 'pending',
      }),
      ...(media?.length && { media }),
      ...(trace && { reply: trace.publication.status }),
    };
    return {
      sourceIds: visibleIds,
      status,
      ...(includeCurrent && privateState && { confirmation: privateState.confirmation }),
    };
  });
}
