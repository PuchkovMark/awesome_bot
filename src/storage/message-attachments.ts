import type { ChatAction, ConnectionScope, UserId } from '../contracts/index';
import type { Storage } from './types';
import { historyBounds } from './history-retention-store';
import { lifecycleBackend } from './lifecycle-store';
import { requireInput } from './validation';

export type AttachmentSource = NonNullable<ChatAction['attachments']>[number];
export interface FoundAttachment extends Omit<AttachmentSource, 'reference'> {
  readonly id: number;
  readonly timestamp: number;
  readonly author: string;
  readonly name: string | null;
  readonly caption: string;
  readonly reference: string | null;
}
export interface AttachmentFilter {
  cutoffId: number;
  kind?: FoundAttachment['kind'];
  author?: UserId;
  authorName?: string;
  filename?: string;
  caption?: string;
  from?: number;
  to?: number;
  reply?: string;
  sourceId?: number;
  position?: number;
}

/** Отсев по журналу предшествует подсчёту. Не выдаём ссылки на скачивание даже для просмотра. */
export function searchAttachments(
  storage: Storage,
  scope: ConnectionScope,
  filter: AttachmentFilter,
) {
  return lifecycleBackend(storage).transaction(scope, (db) => {
    const {
      cutoffId,
      kind,
      author,
      authorName,
      filename,
      caption,
      from,
      to,
      reply,
      sourceId,
      position,
    } = filter;
    requireInput(Number.isSafeInteger(cutoffId) && cutoffId > 0);
    requireInput(from === undefined || to === undefined || from < to);
    const bounds = historyBounds(db, scope.chatId);
    const rows = db
      .prepare(
        `
      SELECT a.message_id AS id,m.platform_message_id AS messageId,a.position,a.kind,
        a.name,a.reference,substr(m.author_name,1,80) AS author,m.timestamp,
        substr(m.text,1,120) AS caption,count(*) OVER() AS found
      FROM message_attachments a JOIN personal_visible_messages m
        ON m.chat_id=a.chat_id AND m.id=a.message_id
      WHERE a.chat_id=@chatId AND a.generation=@generation AND m.purpose='conversation'
        AND m.id>@clearedThrough AND m.timestamp>@expiredThrough AND m.id<=@cutoffId
        AND (@kind IS NULL OR a.kind=@kind)
        AND (@author IS NULL OR m.user_id=@author)
        AND (@authorName IS NULL OR instr(search_fold(m.author_name),search_fold(@authorName))>0)
        AND (@filename IS NULL OR instr(search_fold(a.name),search_fold(@filename))>0)
        AND (@caption IS NULL OR instr(search_fold(m.text),search_fold(@caption))>0)
        AND (@fromTime IS NULL OR m.timestamp>=@fromTime)
        AND (@toTime IS NULL OR m.timestamp<@toTime)
        AND (@reply IS NULL OR m.platform_message_id=@reply)
        AND (@sourceId IS NULL OR m.id=@sourceId)
        AND (@position IS NULL OR a.position=@position)
      ORDER BY m.timestamp DESC,m.id DESC,a.position LIMIT 10`,
      )
      .all({
        ...scope,
        ...bounds,
        cutoffId,
        kind: kind ?? null,
        author: author ?? null,
        authorName: authorName ?? null,
        filename: filename ?? null,
        caption: caption ?? null,
        fromTime: from ?? null,
        toTime: to ?? null,
        reply: reply ?? null,
        sourceId: sourceId ?? null,
        position: position ?? null,
      }) as (FoundAttachment & { found: number })[];
    return { found: rows[0]?.found ?? 0, rows: rows as FoundAttachment[] };
  });
}

export function verifyAttachments(
  storage: Storage,
  scope: ConnectionScope,
  items: readonly FoundAttachment[],
) {
  return items.every((item) => {
    const row = searchAttachments(storage, scope, {
      cutoffId: item.id,
      sourceId: item.id,
      position: item.position,
    }).rows[0];
    return (
      !!row &&
      item.messageId === row.messageId &&
      item.kind === row.kind &&
      item.reference === row.reference &&
      item.name === row.name &&
      item.caption === row.caption &&
      item.author === row.author &&
      item.timestamp === row.timestamp
    );
  });
}
