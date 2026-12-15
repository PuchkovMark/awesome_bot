import { createHash } from 'node:crypto';
import type { Database } from 'better-sqlite3';
import type { ChatAction, ConnectionScope, UserId } from '../contracts/index';
import { readChatControl } from './chat-control-store';
import { historySourcesVisible } from './history-retention-store';
import { readMessage } from './messages';

export const messageHash = (text: string) =>
  createHash('sha256').update(text, 'utf8').digest('hex');
export interface PinSource {
  id: number;
  messageId: string;
  hash: string;
}
export interface PinDraft {
  question: number;
  operation: 'pin' | 'unpin';
  target: PinSource;
  previous: PinSource | null;
  until: number;
  buttons: boolean;
}

export function pinMessage(
  db: Database,
  scope: ConnectionScope,
  receipt: string,
  cutoff = Number.MAX_SAFE_INTEGER,
) {
  const id = db
    .prepare(
      "SELECT id FROM messages WHERE chat_id=? AND platform_message_id=? AND id<=? AND purpose='conversation'",
    )
    .pluck()
    .get(scope.chatId, receipt, cutoff) as number | undefined;
  const message = id && readMessage(db, scope.chatId, id);
  return message ? { ...message, hash: messageHash(message.text) } : undefined;
}

export function pinMatches(db: Database, scope: ConnectionScope, draft: PinDraft) {
  return (
    historySourcesVisible(db, scope.chatId, [draft.question]) &&
    [draft.target, draft.previous].every((item) => {
      if (!item) return true;
      const latest = pinMessage(db, scope, item.messageId);
      return latest?.id === item.id && latest.hash === item.hash;
    })
  );
}

export function recordPinRequest(
  db: Database,
  scope: ConnectionScope,
  draft: PinDraft,
  prompt: string,
) {
  const response = pinMessage(db, scope, prompt);
  if (!response || response.role !== 'assistant' || !pinMatches(db, scope, draft)) return;
  const { target, previous } = draft;
  db.prepare(
    `INSERT OR IGNORE INTO pin_requests
    (prompt_id,chat_id,generation,question_id,control_revision,connection_revision,operation,
    target_id,target_hash,previous_id,previous_hash,buttons,expires_at)
    SELECT ?,chat_id,generation,?,?,revision,?,?,?,?,?,?,? FROM chat_connections WHERE chat_id=? AND generation=?`,
  ).run(
    response.id,
    draft.question,
    readChatControl(db, scope.chatId).responseRevision,
    draft.operation,
    target.id,
    target.hash,
    previous?.id ?? null,
    previous?.hash ?? null,
    Number(draft.buttons),
    draft.until,
    scope.chatId,
    scope.generation,
  );
}
export type PinState = 'pending' | 'confirming' | 'confirmed' | 'declined' | 'rejected' | 'unknown';
export interface PinRequest extends PinDraft {
  promptId: number;
  prompt: string;
  state: PinState;
  current: boolean;
}
export function readPinRequest(
  db: Database,
  scope: ConnectionScope,
  prompt: string,
): PinRequest | undefined {
  const row = db
    .prepare(
      `SELECT r.prompt_id AS promptId,r.question_id AS question,r.state,r.operation,r.expires_at AS until,
      r.target_id AS tid,r.target_hash AS thash,t.platform_message_id AS target,
      r.previous_id AS pid,r.previous_hash AS phash,p.platform_message_id AS previous,r.buttons,
      r.control_revision AS control,r.connection_revision=c.revision AS unchanged
    FROM pin_requests r JOIN messages a ON r.prompt_id=a.id JOIN messages t ON r.target_id=t.id
      LEFT JOIN messages p ON r.previous_id=p.id JOIN chat_connections c ON c.chat_id=r.chat_id AND c.generation=r.generation
    WHERE r.chat_id=? AND r.generation=? AND a.platform_message_id=?`,
    )
    .get(scope.chatId, scope.generation, prompt) as
    | {
        promptId: number;
        question: number;
        state: PinState;
        operation: 'pin' | 'unpin';
        until: number;
        tid: number;
        thash: string;
        target: string;
        pid: number | null;
        phash: string | null;
        previous: string | null;
        buttons: number;
        control: number;
        unchanged: number;
      }
    | undefined;
  if (!row) return;
  const { promptId, question, state, operation, until } = row;
  const control = readChatControl(db, scope.chatId);
  const request = {
    promptId,
    question,
    state,
    operation,
    until,
    prompt,
    buttons: !!row.buttons,
    target: { id: row.tid, messageId: row.target, hash: row.thash },
    previous: row.pid ? { id: row.pid, messageId: row.previous!, hash: row.phash! } : null,
  };
  const now = Date.now();
  return {
    ...request,
    current:
      control.enabled &&
      control.mode !== 'silent' &&
      (control.pausedUntil ?? 0) <= now &&
      control.responseRevision === row.control &&
      !!row.unchanged &&
      until > now &&
      historySourcesVisible(db, scope.chatId, [promptId]) &&
      pinMatches(db, scope, request),
  };
}

export function pinChange(scope: ConnectionScope, request: PinRequest, actor: UserId): ChatAction {
  return {
    id: 'pin-' + scope.generation + '-' + request.promptId,
    kind: request.operation,
    purpose: 'pin',
    userId: actor,
    target: request.target.messageId,
    targetHash: request.target.hash,
    previous: request.previous?.messageId ?? null,
    ...(request.previous && { previousHash: request.previous.hash }),
  };
}

export function consumePin(
  db: Database,
  scope: ConnectionScope,
  request: PinRequest,
  actor: UserId,
  decision: 'confirming' | 'declined' | 'rejected',
) {
  const fresh = readPinRequest(db, scope, request.prompt);
  if (!fresh?.current || fresh.state !== 'pending' || fresh.promptId !== request.promptId)
    return false;
  return (
    db
      .prepare(
        `UPDATE pin_requests SET state=?,actor=?,next_check=? WHERE chat_id=? AND generation=?
    AND prompt_id=? AND state='pending'`,
      )
      .run(
        decision,
        decision === 'confirming' ? actor : null,
        Date.now() + 30_000,
        scope.chatId,
        scope.generation,
        fresh.promptId,
      ).changes === 1
  );
}

export function finishPin(
  db: Database,
  scope: ConnectionScope,
  promptId: number,
  state: 'unknown' | 'rejected' | 'confirmed',
) {
  db.prepare(
    `UPDATE pin_requests SET state=?,actor=CASE WHEN ?='unknown' THEN actor ELSE NULL END,next_check=?
    WHERE prompt_id=? AND chat_id=? AND generation=? AND state IN ('confirming','unknown')`,
  ).run(state, state, Date.now() + 30_000, promptId, scope.chatId, scope.generation);
}
