import type { Database } from 'better-sqlite3';
import type { ChatAction, ConnectionScope } from '../contracts/index';
import { historySourcesVisible } from './history-retention-store';

export interface ReplyAction {
  readonly operation:
    | 'react'
    | 'remove'
    | 'sticker'
    | 'edit'
    | 'card'
    | 'map'
    | 'choice'
    | 'attachments'
    | 'pin_confirmation';
  readonly question: number;
  readonly target: number;
  readonly source?: number;
  readonly request: ChatAction;
  readonly text: string;
  readonly ids?: readonly number[];
  readonly card?: import('./reply-cards').ReplyCard;
  readonly pin?: import('./pin-requests').PinDraft & { revision: number };
}

export function replySourceIds(action: ReplyAction) {
  return [
    ...new Set([
      action.question,
      action.target,
      ...(action.source ? [action.source] : []),
      ...(action.ids ?? []),
    ]),
  ];
}

/** Цель и действие фиксируются до вызова адаптера. Восстановление допускает только сверку. */
export function startReplyAction(db: Database, scope: ConnectionScope, action: ReplyAction) {
  if (!historySourcesVisible(db, scope.chatId, replySourceIds(action))) return false;
  const { request } = action;
  if (
    !request.target ||
    !db
      .prepare('SELECT 1 FROM messages WHERE id=? AND chat_id=? AND platform_message_id=?')
      .get(action.target, scope.chatId, request.target)
  )
    return false;
  return (
    db
      .prepare(
        `INSERT OR IGNORE INTO reply_actions
    (action_id,chat_id,generation,question_id,target_id,source_id,operation,state,arguments,next_check)
    VALUES(?,?,?,?,?,?,?,'pending',?,?)`,
      )
      .run(
        request.id,
        scope.chatId,
        scope.generation,
        action.question,
        action.target,
        action.source ?? null,
        action.operation,
        JSON.stringify(action),
        Date.now() + 60_000,
      ).changes === 1
  );
}

export function checkReplyAction(db: Database, scope: ConnectionScope, now: number) {
  const next = db
    .prepare(
      `SELECT action_id, arguments FROM reply_actions
 WHERE chat_id=? AND generation=? AND state IN ('pending','unknown') AND next_check<=?
 ORDER BY next_check LIMIT 1`,
    )
    .get(scope.chatId, scope.generation, now) as
    { action_id: string; arguments: string } | undefined;
  if (!next) return;
  db.prepare('UPDATE reply_actions SET next_check=? WHERE action_id=?').run(
    now + 60_000,
    next.action_id,
  );
  const action = JSON.parse(next.arguments) as ReplyAction;
  if (historySourcesVisible(db, scope.chatId, replySourceIds(action))) return action;
}
export function finishReplyAction(
  db: Database,
  scope: ConnectionScope,
  action: ReplyAction,
  status: 'confirmed' | 'rejected' | 'unknown',
  receipt?: string,
  version?: number,
) {
  return (
    db
      .prepare(
        `UPDATE reply_actions SET state=@status,receipt=@receipt,version=@version,
 arguments=CASE WHEN @status='unknown' THEN arguments ELSE NULL END,
 next_check=CASE WHEN @status='unknown' THEN @due ELSE NULL END
 WHERE chat_id=@chatId AND generation=@generation AND action_id=@id AND state IN ('unknown','pending')`,
      )
      .run({
        status,
        receipt: receipt ?? null,
        version: version ?? null,
        due: Date.now() + 60_000,
        chatId: scope.chatId,
        generation: scope.generation,
        id: action.request.id,
      }).changes === 1
  );
}
export function ownsReaction(db: Database, scope: ConnectionScope, target: number) {
  return (
    db
      .prepare(
        `SELECT operation FROM reply_actions WHERE chat_id=? AND generation=? AND target_id=?
 AND state='confirmed' AND operation IN ('react','remove') ORDER BY question_id DESC LIMIT 1`,
      )
      .pluck()
      .get(scope.chatId, scope.generation, target) === 'react'
  );
}
