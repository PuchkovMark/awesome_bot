import type { Database } from 'better-sqlite3';
import type { ConnectionScope } from '../contracts/index';
import { assessChange } from '../core/message-router/reply-freshness';
import { historyBounds } from './history-retention-store';

interface Row {
  id: number;
  author: string;
  text: string;
  platformId: string;
  parent: string | null;
}
const fields =
  'id,user_id AS author,platform_message_id AS platformId,reply_to_message_id AS parent,substr(text,1,2049) AS text';

export function laterReplies(
  db: Database,
  scope: ConnectionScope,
  id: number,
  frontier: number | null,
  now: number,
) {
  const bounds = historyBounds(db, scope.chatId, now);
  const params = {
    ...scope,
    id,
    frontier: frontier ?? Number.MAX_SAFE_INTEGER,
    cleared: bounds.clearedThrough,
    expired: bounds.expiredThrough,
  };
  const visible =
    "chat_id=@chatId AND timestamp>@expired AND purpose='conversation' AND role='user'";
  const question = db
    .prepare(
      `SELECT ${fields} FROM personal_visible_messages WHERE ${visible} AND id=@id AND id>@cleared
  AND EXISTS(SELECT 1 FROM chat_connections c LEFT JOIN connection_source_boundaries b USING(chat_id,generation)
  WHERE c.chat_id=@chatId AND c.generation=@generation AND c.state='active' AND @id>coalesce(b.message_floor,0))`,
    )
    .get(params) as Row | undefined;
  if (!question) return null;
  const rows = db
    .prepare(
      `SELECT ${fields} FROM personal_visible_messages WHERE ${visible} AND sender_bot=0 AND id>@id
    AND (id>@frontier OR reply_to_message_id=@platformId) ORDER BY id LIMIT 33`,
    )
    .all({ ...params, platformId: question.platformId }) as Row[];
  if (rows.length > 32) return null;
  return rows.map((row) => ({ id: row.id, text: row.text, ...assessChange(question, row) }));
}

export function reviewReply(
  db: Database,
  scope: ConnectionScope,
  jobId: number,
  id: number,
  now: number,
) {
  const rows = laterReplies(db, scope, id, id, now);
  if (!rows) return null;
  const changed = rows.filter((r) => r.kind === 'correction');
  if (changed.length > 1) return null;
  const row = changed[0];
  const frontier = rows.at(-1)?.id ?? id;
  if (row) {
    if (
      db
        .prepare(
          `UPDATE queue_jobs SET correction_source=@source,correction_frontier=@frontier
     WHERE id=@jobId AND message_id=@id AND chat_id=@chatId AND generation=@generation
       AND state='terminal' AND correction_source IS NULL`,
        )
        .run({ ...scope, id, jobId, source: row.id, frontier }).changes !== 1
    )
      return null;
  }
  return { row, frontier };
}

export function reviewCurrent(
  db: Database,
  scope: ConnectionScope,
  id: number,
  review: NonNullable<ReturnType<typeof reviewReply>>,
) {
  const rows = laterReplies(db, scope, id, id, Date.now());
  if (!rows) return false;
  const changes = rows.filter((r) => r.kind === 'correction');
  return review.row
    ? changes.length === 1 &&
        changes[0]?.id === review.row.id &&
        changes[0].answer === review.row.answer &&
        changes[0].text === review.row.text
    : changes.length === 0;
}
