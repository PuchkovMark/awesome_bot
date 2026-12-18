import { createHash } from 'node:crypto';
import type { Database } from 'better-sqlite3';
import type { ConnectionScope } from '../contracts';
import { requestedTitle, selectedReference } from '../core/context/private-conversation';
import { historyBounds } from './history-retention-store';
import { privateNumber } from './private-context-scope';

const digest = (text: string) => createHash('sha256').update(text).digest('hex');

interface Receipt {
  source: string;
  request?: string;
  target?: number;
  more?: boolean;
  ids: number[];
}
type Excerpt = { role: string; timestamp: number; text: string; truncated: number };

// После перезапуска по одному тексту нельзя отличить прямую реплику от
// подписи к пересылке. На входе запоминаем только её отпечаток, без поиска.
export function acknowledgeReference(db: Database, id: number, text: string) {
  db.prepare('INSERT INTO private_context_reads VALUES(?,?)').run(
    id,
    JSON.stringify({ source: digest(text), ids: [] }),
  );
}

export function directQuestion(db: Database, scope: ConnectionScope, id: number) {
  const row = db
    .prepare(
      `SELECT m.text,r.sources FROM private_context_reads r
       JOIN personal_visible_messages m ON m.id=r.message_id
       JOIN private_context_messages p ON p.message_id=m.id AND p.chat_id=m.chat_id
       JOIN chats c ON c.chat_id=m.chat_id
       WHERE r.message_id=@id AND m.chat_id=@chatId AND p.generation=@generation
         AND p.number=@number AND m.user_id=@chatId AND m.role='user' AND m.sender_bot=0
         AND m.attachment_count=0 AND m.reply_to_message_id IS NULL AND m.purpose='conversation'
         AND c.enabled=1 AND c.response_mode<>'silent' AND m.id>@clearedThrough AND m.timestamp>@expiredThrough`,
    )
    .get({ ...scope, ...historyBounds(db, scope.chatId), number: privateNumber(db, scope), id }) as
    { text: string; sources: string } | undefined;
  if (!row) return;
  const receipt: Receipt = JSON.parse(row.sources);
  if (receipt.source !== digest(row.text) || !Array.isArray(receipt.ids)) return;
  return { text: row.text, receipt };
}

export function previousReadCurrent(
  db: Database,
  scope: ConnectionScope,
  id: number,
  expected?: string,
) {
  const saved = db
    .prepare('SELECT sources FROM private_context_reads WHERE message_id=?')
    .pluck()
    .get(id);
  if (expected !== undefined && expected !== saved) return false;
  if (typeof saved !== 'string') return true;
  // У ранних записей 114 был только список ID. Проверяем зависимости
  // опубликованного ответа, но не разрешаем новое чтение по такой записи.
  const receipt: Receipt | number[] = JSON.parse(saved);
  if (!Array.isArray(receipt) && !directQuestion(db, scope, id)) return false;
  const ids = Array.isArray(receipt) ? receipt : receipt.ids;
  if (!ids.length) return true;
  const target = Array.isArray(receipt) ? null : receipt.target;
  return (
    db
      .prepare(
        `SELECT count(*)=json_array_length(@ids) FROM json_each(@ids) x
         JOIN personal_visible_messages m ON x.type='integer' AND m.id=x.value
         JOIN private_context_messages p ON p.message_id=m.id AND p.chat_id=m.chat_id
         WHERE m.chat_id=@chatId AND p.generation=@generation AND m.purpose='conversation'
           AND (@target IS NULL OR p.number=@target)
           AND m.id>@clearedThrough AND m.timestamp>@expiredThrough AND m.id<@id`,
      )
      .pluck()
      .get({
        ...scope,
        ...historyBounds(db, scope.chatId),
        ids: JSON.stringify(ids),
        id,
        target,
      }) === 1
  );
}

function searchPhrase(query: string) {
  const terms = query.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu);
  if (!terms || terms.length > 6) return;
  return terms
    .map(
      (term) =>
        '"' +
        term.replace(/([а-яё]{4,})(ами|ями|ой|ей|ах|ях|ов|ев|ая|ую|а|е|и|у|ы|я|ю)$/u, '$1') +
        '"*',
    )
    .join(' AND ');
}

export function readPrevious(
  db: Database,
  scope: ConnectionScope,
  id: number,
  reference: string,
  query: string,
) {
  const question = directQuestion(db, scope, id);
  if (!question) return;
  const { text, receipt } = question;
  const selected = selectedReference(text, reference, query);
  const phrase = searchPhrase(query);
  if (!selected || !phrase) return;
  const request = digest(JSON.stringify([reference, query]));
  if (receipt.request && receipt.request !== request) return;
  const items = db
    .prepare('SELECT number,title FROM private_contexts WHERE chat_id=? AND generation=?')
    .all(scope.chatId, scope.generation) as { number: number; title: string }[];
  const exact = items.filter(
    (row) =>
      selected.number === row.number || row.title.toLowerCase() === selected.title?.toLowerCase(),
  );
  const candidates = exact.length
    ? exact
    : items.filter(
        (row) => selected.title && requestedTitle(row.title) === requestedTitle(selected.title),
      );
  if (candidates.length !== 1 || candidates[0]!.number === privateNumber(db, scope))
    return { notice: 'Уточни номер другого разговора из списка /контексты и что в нём найти.' };
  const target = candidates[0]!.number;
  if (receipt.request && (receipt.target !== target || !previousReadCurrent(db, scope, id))) return;

  // Повтор одного вызова после сбоя может получить только прежние источники.
  const rows = db
    .prepare(
      `SELECT m.id,m.role,m.timestamp,substr(snippet(messages_fts,0,'','','…',42),1,700) AS text,
         length(m.text)>length(substr(snippet(messages_fts,0,'','','…',42),1,700)) AS truncated
       FROM messages_fts CROSS JOIN personal_visible_messages m ON m.id=messages_fts.rowid
       JOIN private_context_messages p ON p.message_id=m.id AND p.chat_id=m.chat_id
       WHERE messages_fts MATCH @phrase AND m.chat_id=@chatId AND p.generation=@generation AND p.number=@target
         AND m.purpose='conversation' AND m.id<@id AND m.id>@clearedThrough AND m.timestamp>@expiredThrough
         AND (@ids IS NULL OR m.id IN (SELECT value FROM json_each(@ids)))
       ORDER BY m.id DESC LIMIT 6`,
    )
    .all({
      ...scope,
      ...historyBounds(db, scope.chatId),
      id,
      target,
      phrase,
      ids: receipt.request ? JSON.stringify(receipt.ids) : null,
    }) as (Excerpt & { id: number })[];
  const ids = rows.slice(0, 5).map((row) => row.id);
  if (receipt.request && ids.length !== receipt.ids.length) return;
  const more = receipt.more ?? rows.length > ids.length;
  const saved = JSON.stringify({ source: receipt.source, request, target, ids, more });
  if (!receipt.request)
    db.prepare('UPDATE private_context_reads SET sources=? WHERE message_id=?').run(saved, id);
  if (!ids.length)
    return { notice: 'В доступных сообщениях этого разговора совпадений нет. Уточни, что найти.' };
  return {
    saved,
    excerpts: rows
      .slice(0, 5)
      .map(({ role, timestamp, text, truncated }) => ({ role, timestamp, text, truncated })),
    more,
  };
}
