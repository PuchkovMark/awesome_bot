import type { Database } from 'better-sqlite3';

interface OwnerNoticeRow {
  id: number;
  at: number;
  chatId: string;
  generation: number;
  delivery: string;
}

export function ownerServiceNotices(
  db: Database,
  now: number,
  retentionDays: number,
  cursor: string | undefined,
  limit: number,
) {
  const [before, id] = cursor ? cursor.split('/').map(Number) : [now, Number.MAX_SAFE_INTEGER];
  const rows = db
    .prepare(
      `SELECT p.id,p.notice_created_at AS at,p.chat_id AS chatId,p.generation,p.state AS delivery
    FROM disclosure_publications p JOIN chat_connections c USING(chat_id,generation) LEFT JOIN chats s USING(chat_id)
    WHERE p.kind='owner' AND p.notice_created_at>? AND p.notice_created_at<=? AND (p.notice_created_at,p.id)<(?,?)
      AND c.state='active' AND coalesce(s.enabled,1)=1
    ORDER BY p.notice_created_at DESC,p.id DESC LIMIT ?`,
    )
    .all(now - retentionDays * 86_400_000, now, before, id, limit + 1) as OwnerNoticeRow[];
  const notices = rows.slice(0, limit).map((row) => ({
    id: 'disclosure/' + row.generation + '/' + row.id,
    at: new Date(row.at).toISOString(),
    kind: 'chat_suspended',
    reason: 'missing_send_permission',
    chatId: row.chatId,
    generation: row.generation,
    delivery: row.delivery,
  }));
  const last = rows[limit - 1];
  return { notices, next: rows.length > limit && last ? last.at + '/' + last.id : null };
}
