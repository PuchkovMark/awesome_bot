import type { Database } from 'better-sqlite3';
import type { ConnectionScope, UserId } from '../contracts/index';
import type { ReplyAction } from './reply-actions';
import { historyBounds } from './history-retention-store';
import { messageHash, pinMessage } from './pin-requests';
import { updatePublishedText } from './published-text';

export function recordOrdinaryReply(
  db: Database,
  scope: ConnectionScope,
  receipt: string,
  author: UserId,
) {
  const response = pinMessage(db, scope, receipt);
  if (
    !response ||
    response.role !== 'assistant' ||
    response.userId !== author ||
    response.attachmentCount
  )
    return;
  db.prepare(
    `INSERT OR IGNORE INTO ordinary_replies(response_id,chat_id,generation,author,parent,version,digest)
    VALUES(?,?,?,?,?,1,?)`,
  ).run(
    response.id,
    scope.chatId,
    scope.generation,
    author,
    response.replyToMessageId ?? null,
    response.hash,
  );
}

export function ordinaryReply(db: Database, scope: ConnectionScope, receipt: string) {
  const response = pinMessage(db, scope, receipt);
  if (!response || response.role !== 'assistant' || response.attachmentCount) return;
  const row = db
    .prepare(
      `SELECT version FROM ordinary_replies
 WHERE response_id=? AND chat_id=? AND generation=? AND author=? AND parent IS ? AND digest=?`,
    )
    .get(
      response.id,
      scope.chatId,
      scope.generation,
      response.userId,
      response.replyToMessageId ?? null,
      response.hash,
    ) as { version: number } | undefined;
  if (row) return { ...response, ...row };
}

export function announcementCandidates(db: Database, scope: ConnectionScope, target: number) {
  const bounds = historyBounds(db, scope.chatId);
  return db
    .prepare(
      `SELECT m.id,m.user_id AS userId,substr(m.text,1,1025) AS text,
    m.reply_to_message_id AS parent,
    EXISTS(SELECT 1 FROM personal_answer_sources s WHERE s.answer_id=? AND s.source_id=m.id) AS linked
    FROM personal_visible_messages m WHERE m.chat_id=? AND m.id>? AND m.timestamp>?
    AND m.role='user' AND m.purpose='conversation' AND m.sender_bot=0
    AND m.forwarded_sources IS NULL AND instr(m.text,':')>0
    ORDER BY m.id DESC LIMIT 100`,
    )
    .all(target, scope.chatId, bounds.clearedThrough, bounds.expiredThrough) as {
    id: number;
    userId: UserId;
    text: string;
    parent: string | null;
    linked: number;
  }[];
}

/** Сверка с выданной редакцией работает и после перезапуска, не откатывая новую версию. */
export function confirmCorrection(
  db: Database,
  scope: ConnectionScope,
  action: ReplyAction,
  version: number,
) {
  const { request, source } = action;
  if (!request.target || request.kind !== 'edit' || !source) return;
  const current = ordinaryReply(db, scope, request.target);
  if (
    !current ||
    current.id !== action.target ||
    current.version !== request.version ||
    version !== current.version + 1 ||
    current.hash !== request.targetHash ||
    action.text !== request.text
  )
    return;
  updatePublishedText(db, scope, current.id, action.text);
  db.prepare(
    'UPDATE ordinary_replies SET digest=?,version=? WHERE response_id=? AND version=?',
  ).run(messageHash(action.text), version, current.id, current.version);
  db.prepare('INSERT OR IGNORE INTO personal_answer_sources(answer_id,source_id) VALUES(?,?)').run(
    current.id,
    source,
  );
}
