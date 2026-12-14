import type { Database } from 'better-sqlite3';
import type { ConnectionScope } from '../contracts/index';
import {
  choiceQuestion,
  choiceWindow,
  ordinalChoice,
  withinChoiceWindow,
} from '../core/message-router/followup';
import { readChatControl } from './chat-control-store';
import { historySourcesVisible } from './history-retention-store';

export function confirmChoice(
  db: Database,
  scope: ConnectionScope,
  original: number,
  receipt: string,
  now: number,
) {
  const question = db
    .prepare(
      `SELECT q.id,q.text FROM messages q JOIN messages o
    ON o.chat_id=q.chat_id AND o.platform_message_id=q.reply_to_message_id
    WHERE q.chat_id=? AND q.platform_message_id=? AND q.role='assistant' AND q.purpose='conversation'
      AND o.id=? AND o.role='user' AND o.sender_bot=0 AND o.purpose='conversation' AND o.id<q.id`,
    )
    .get(scope.chatId, receipt, original) as { id: number; text: string } | undefined;
  if (!question || !choiceQuestion(question.text)) return;
  const control = readChatControl(db, scope.chatId);
  if (!control.enabled || control.mode === 'silent') return;
  db.prepare(
    'INSERT OR IGNORE INTO group_choices(question,original,chat_id,generation,revision,confirmed_at) VALUES(?,?,?,?,?,?)',
  ).run(question.id, original, scope.chatId, scope.generation, control.responseRevision, now);
}

export type ChoiceObservation =
  'form' | 'expired' | 'competing' | 'undisclosed' | 'candidate' | 'unmatched' | 'restricted';
interface Pair {
  question: number;
  original: number;
  confirmed: number;
}
export function openChoice(
  db: Database,
  scope: ConnectionScope,
  messageId: number,
  now: number,
  window = choiceWindow,
  observe?: (stage: ChoiceObservation) => void,
) {
  const control = readChatControl(db, scope.chatId);
  if (!control.enabled || control.mode === 'silent') return;
  const pairs = db
    .prepare(
      `SELECT p.question,p.original,p.confirmed_at AS confirmed FROM group_choices p
   JOIN messages o ON o.id=p.original JOIN messages m ON m.id=@messageId AND m.chat_id=p.chat_id
   WHERE p.chat_id=@chatId AND p.generation=@generation AND p.revision=@revision AND p.confirmed_at>=@since
     AND p.consumed IS NULL AND p.question<m.id AND o.user_id=m.user_id AND m.role='user' AND m.sender_bot=0
     AND m.reply_to_message_id IS NULL AND m.purpose='conversation' AND coalesce(m.attachment_count,0)=0
     AND NOT EXISTS(SELECT 1 FROM messages x WHERE x.chat_id=p.chat_id AND x.id>p.question
           AND x.id<m.id AND x.role='user' AND x.user_id=m.user_id) LIMIT 2`,
    )
    .all({
      ...scope,
      messageId,
      revision: control.responseRevision,
      since: now - window.seconds * 1000,
    }) as Pair[];
  const pair = pairs[0];
  if (pairs.length !== 1 || !pair) {
    if (observe) {
      try {
        const expired =
          !pair &&
          !!db
            .prepare(
              `SELECT 1 FROM group_choices p JOIN messages o ON p.original=o.id JOIN messages m ON m.id=?
         WHERE p.chat_id=? AND p.generation=? AND p.revision=? AND o.user_id=m.user_id AND p.confirmed_at<?
         AND p.consumed IS NULL AND p.question<m.id LIMIT 1`,
            )
            .get(
              messageId,
              scope.chatId,
              scope.generation,
              control.responseRevision,
              now - window.seconds * 1000,
            );
        observe(pairs.length > 1 ? 'competing' : expired ? 'expired' : 'unmatched');
      } catch {
        /* Неизвестная причина не влияет на решение. */
      }
    }
    return;
  }
  const between = db
    .prepare(
      `SELECT id,instr(text,'?') AS question FROM messages WHERE chat_id=? AND id>? AND id<? AND role='user'
   AND coalesce(sender_bot,0)=0 ORDER BY id LIMIT ?`,
    )
    .all(scope.chatId, pair.question, messageId, window.bystanders + 1) as {
    id: number;
    question: number;
  }[];
  const input = db.prepare('SELECT text FROM messages WHERE id=?').get(messageId) as {
    text: string;
  };
  if (between.some((row) => row.question > 0)) {
    observe?.('competing');
    return;
  }
  if (
    !ordinalChoice(input.text) ||
    !withinChoiceWindow(now - pair.confirmed, between.length, window) ||
    !historySourcesVisible(
      db,
      scope.chatId,
      [pair.original, pair.question, ...between.map((m) => m.id), messageId],
      now,
    )
  )
    return;
  return pair;
}
