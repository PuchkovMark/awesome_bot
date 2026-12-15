import type { Database } from 'better-sqlite3';
import type { ConnectionScope, UserId } from '../contracts/index';
import type { Storage } from './types';
import { historySourcesVisible } from './history-retention-store';
import { lifecycleBackend } from './lifecycle-store';
import { visibleWebIds } from './web-answer-sources';
import type { ShownItem } from '../contracts/shown-item';
export type { ShownItem } from '../contracts/shown-item';
const dependencies = (items: readonly ShownItem[]) =>
  items.flatMap((item) => (item.sourceId === undefined ? [] : [item.sourceId]));
function consistent(items: readonly ShownItem[]) {
  return (
    items.length > 0 &&
    items.length <= 20 &&
    new Set(items.map((it) => it.position)).size === items.length &&
    items.every(
      (it) =>
        it.itemId &&
        it.name &&
        Number.isSafeInteger(it.position) &&
        it.position > 0 &&
        it.position <= 20,
    )
  );
}
/** Вызывается при записи подтверждённой части ответа в той же транзакции. */
export function recordShownSelection(
  db: Database,
  scope: ConnectionScope,
  answer: string,
  question: number,
  items: readonly ShownItem[],
) {
  if (
    !consistent(items) ||
    !historySourcesVisible(db, scope.chatId, [...new Set([question, ...dependencies(items)])])
  )
    return;
  db.prepare(
    `INSERT OR IGNORE INTO shown_selections(answer_id,question_id,chat_id,generation,items)
 SELECT a.id,q.id,a.chat_id,?,? FROM messages a JOIN messages q ON q.id=? AND q.chat_id=a.chat_id
 WHERE a.chat_id=? AND a.platform_message_id=? AND a.role='assistant' AND q.role='user' AND q.id<a.id`,
  ).run(scope.generation, JSON.stringify(items), question, scope.chatId, answer);
}
export function readShownSelection(
  storage: Storage,
  scope: ConnectionScope,
  current: number,
  author: UserId,
  reply?: string,
) {
  return lifecycleBackend(storage).transaction(scope, (db) => {
    const rows = db
      .prepare(
        `SELECT s.answer_id,s.question_id,s.items FROM shown_selections s
 JOIN messages a ON a.id=s.answer_id JOIN messages q ON q.id=s.question_id
 JOIN messages m ON m.id=@current AND m.chat_id=s.chat_id AND m.role='user' AND m.user_id=@author
 WHERE s.chat_id=@chat AND s.generation=@generation AND a.id<m.id
 AND ((@reply IS NOT NULL AND m.reply_to_message_id=@reply AND s.question_id IN (
 SELECT x.question_id FROM shown_selections x JOIN messages p ON p.id=x.answer_id
 WHERE x.chat_id=s.chat_id AND x.generation=s.generation AND p.id<m.id AND p.platform_message_id=@reply
 ))
 OR (@reply IS NULL AND m.reply_to_message_id IS NULL AND q.user_id=@author))
 ORDER BY a.id DESC LIMIT 21`,
      )
      .all({
        current,
        author,
        chat: scope.chatId,
        generation: scope.generation,
        reply: reply ?? null,
      }) as { answer_id: number; question_id: number; items: string }[];
    const row = rows[0];
    if (!row || rows.some((r) => r.question_id !== row.question_id)) return;
    const items = rows
      .flatMap((r) => JSON.parse(r.items) as ShownItem[])
      .sort((a, b) => a.position - b.position);
    if (!consistent(items)) return;
    const ids = visibleWebIds(
      db,
      scope,
      rows.map((r) => r.answer_id),
      row.question_id,
    );
    if (!ids || !historySourcesVisible(db, scope.chatId, [...new Set(dependencies(items))])) return;
    return { items, ids: [...new Set([...ids, ...dependencies(items)])] };
  });
}
