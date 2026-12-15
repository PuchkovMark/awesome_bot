import type { Database } from 'better-sqlite3';
import type { ConnectionScope, UserId } from '../contracts/index';
import { readChatControl } from './chat-control-store';
import { recordShownSelection, type ShownItem } from './shown-selections';
import { confirmChoice } from './group-choices';
import { messageHash } from './pin-requests';
import { visibleWebIds } from './web-answer-sources';
import { placeReply, selectionNumber, usablePlaces } from '../tools/reply-cards';

export interface ReplyCard {
  items: readonly ShownItem[];
  until: number;
  buttons: boolean;
}
export function recordReplyCard(
  db: Database,
  scope: ConnectionScope,
  receipt: string,
  question: number,
  text: string,
  card: ReplyCard,
) {
  if (!usablePlaces(card.items)) return;
  recordShownSelection(db, scope, receipt, question, card.items);
  const control = readChatControl(db, scope.chatId);
  db.prepare(
    `INSERT OR IGNORE INTO reply_cards
 (answer_id,chat_id,generation,revision,buttons,expires_at,digest)
 SELECT s.answer_id,s.chat_id,s.generation,?,?,?,?
 FROM shown_selections s JOIN chat_connections c ON c.chat_id=s.chat_id AND c.generation=s.generation
 JOIN messages a ON a.id=s.answer_id JOIN messages q ON q.id=s.question_id
 WHERE s.chat_id=? AND s.generation=? AND s.question_id=? AND a.platform_message_id=? AND a.text=?
 AND a.reply_to_message_id=q.platform_message_id`,
  ).run(
    control.responseRevision,
    Number(card.buttons),
    card.until,
    messageHash(text),
    scope.chatId,
    scope.generation,
    question,
    receipt,
    text,
  );
  if (card.items.length === 2) confirmChoice(db, scope, question, receipt, Date.now());
}

export function readReplyCard(
  db: Database,
  scope: ConnectionScope,
  author: UserId,
  answer: number | string,
) {
  const control = readChatControl(db, scope.chatId);
  if (!control.enabled || control.mode === 'silent' || (control.pausedUntil ?? 0) > Date.now())
    return;
  const row = db
    .prepare(
      `SELECT r.answer_id AS id,s.question_id AS question,r.buttons,r.used,
    a.platform_message_id AS receipt,a.text,r.digest,s.items,g.consumed
   FROM reply_cards r JOIN shown_selections s ON s.answer_id=r.answer_id AND r.chat_id=s.chat_id AND r.generation=s.generation
   JOIN messages a ON r.answer_id=a.id JOIN messages q ON s.question_id=q.id
   JOIN chat_connections c ON c.chat_id=r.chat_id AND c.generation=r.generation
   LEFT JOIN group_choices g ON g.question=r.answer_id
   WHERE r.chat_id=? AND r.generation=? AND r.revision=? AND c.state='active' AND r.expires_at>?
   AND q.id>coalesce((SELECT message_floor FROM connection_source_boundaries b WHERE b.chat_id=s.chat_id AND b.generation=s.generation),0)
   AND q.user_id=? AND a.reply_to_message_id=q.platform_message_id
   AND ` + (typeof answer === 'number' ? 'r.answer_id=?' : 'a.platform_message_id=?'),
    )
    .get(scope.chatId, scope.generation, control.responseRevision, Date.now(), author, answer) as
    | {
        id: number;
        question: number;
        buttons: number;
        used: number;
        receipt: string;
        text: string;
        digest: string;
        items: string;
        consumed: number | null;
      }
    | undefined;
  if (!row || messageHash(row.text) !== row.digest) return;
  const items = JSON.parse(row.items) as ShownItem[];
  const ids = visibleWebIds(db, scope, [row.id], row.question);
  if (!ids || !usablePlaces(items)) return;
  return { ...row, ids, items };
}
export function shortCardReply(
  db: Database,
  scope: ConnectionScope,
  author: UserId,
  question: number,
  input: number,
  text: string,
) {
  if (
    !db
      .prepare('SELECT 1 FROM reply_cards WHERE chat_id=? AND generation=? AND answer_id=?')
      .get(scope.chatId, scope.generation, question)
  )
    return undefined;
  const card = readReplyCard(db, scope, author, question);
  if (!card || card.used || card.consumed !== input) return null;
  const item = card.items.find((it) => it.position === selectionNumber(text));
  return item ? placeReply(card.items, item, false).text : null;
}
