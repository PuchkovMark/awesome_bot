import type { Database } from 'better-sqlite3';
import type { ConnectionScope, UserId } from '../contracts/index';
import { historyBounds } from './history-retention-store';
import { lifecycleBackend } from './lifecycle-store';
import { noticeBackend } from './notice-store';
import type { NoticeReceipt } from './notice-types';
import type { Storage } from './types';

interface Mute {
  user: UserId;
  revision: string;
}
export interface MuteCount extends Mute {
  startedAt: number;
  count: number;
}
const liveMute = `r.chat_id=@chat AND r.generation=@generation AND r.kind='mute'
 AND r.started_at<=@now AND (r.expires_at IS NULL OR r.expires_at>@now)`;

// Отметка создаётся при приёме, до удаления. У повторов одного сообщения общий ключ.
export function activeMutes(
  db: Database,
  scope: ConnectionScope,
  now: number,
  user?: UserId,
  offset = 0,
) {
  return db
    .prepare(
      `SELECT r.user_id AS user, r.revision, r.started_at AS startedAt,
    (SELECT count(*) FROM restriction_attempts a WHERE a.revision=r.revision) AS count
    FROM chat_restrictions r WHERE ${liveMute} AND (@user IS NULL OR r.user_id=@user)
    ORDER BY r.user_id LIMIT 9 OFFSET @offset`,
    )
    .all({
      chat: scope.chatId,
      generation: scope.generation,
      now,
      user: user ?? null,
      offset,
    }) as MuteCount[];
}

// Связываем только подтверждённую отправку. Снятие мута во время доставки
// не мешает записать саму квитанцию, но связь со старой ревизией уже не появится.
export function recordWarning(
  storage: Storage,
  scope: ConnectionScope,
  receipt: NoticeReceipt,
  text: string,
  revision?: string,
) {
  lifecycleBackend(storage).transaction(scope, (db) => {
    const duplicate =
      revision &&
      db
        .prepare('SELECT 1 FROM messages WHERE chat_id=? AND platform_message_id=?')
        .get(scope.chatId, receipt.messageId);
    noticeBackend(storage).recordAnswer(
      scope,
      receipt,
      text,
      undefined,
      undefined,
      undefined,
      'service_notice',
    );
    if (!revision || duplicate) return;
    // Время платформы может быть округлено до секунды. Срок проверяем при чтении.
    db.prepare(
      `INSERT OR IGNORE INTO message_references(id,chat_id)
      SELECT id,chat_id FROM messages WHERE chat_id=? AND platform_message_id=? AND role='assistant' AND purpose='service_notice'`,
    ).run(scope.chatId, receipt.messageId);
    db.prepare(
      `INSERT OR IGNORE INTO mute_warnings(message_id,revision)
      SELECT m.id,r.revision FROM messages m JOIN chat_restrictions r ON r.chat_id=m.chat_id
      WHERE r.generation=@generation AND r.chat_id=@chat AND r.kind='mute'
        AND r.revision=@revision AND m.platform_message_id=@message
        AND m.role='assistant' AND m.purpose='service_notice'`,
    ).run({
      chat: scope.chatId,
      generation: scope.generation,
      revision,
      message: receipt.messageId,
    });
  });
}

export function muteWarning(
  db: Database,
  scope: ConnectionScope,
  reply: string,
  cutoff: number,
  now: number,
) {
  if (
    !db
      .prepare(`SELECT 1 FROM chat_restrictions r WHERE ${liveMute} LIMIT 1`)
      .get({ chat: scope.chatId, generation: scope.generation, now })
  )
    return;
  const bounds = historyBounds(db, scope.chatId, now);
  // Автор отвечает либо прямо на предупреждение, либо на обычную реплику
  // Пенька в ответ на исходный вопрос. Другие служебные записи непрозрачны.
  return db
    .prepare(
      `WITH targets(platform_id,upper_id) AS (
    SELECT @reply,@cutoff
    UNION ALL
    SELECT q.reply_to_message_id,q.id FROM context_visible_messages a
      JOIN context_visible_messages q ON q.chat_id=a.chat_id AND q.platform_message_id=a.reply_to_message_id
    WHERE a.chat_id=@chat AND a.platform_message_id=@reply AND a.role='assistant'
      AND q.role='user' AND q.sender_bot=0
      AND a.purpose='conversation' AND q.purpose='conversation'
      AND q.id>@floor AND q.id<a.id AND a.id<@cutoff
      AND a.timestamp>@expired AND q.timestamp>@expired
  )
  SELECT r.user_id AS user,r.revision FROM targets t
    JOIN context_visible_messages m ON m.platform_message_id=t.platform_id AND m.chat_id=@chat
    JOIN mute_warnings w ON w.message_id=m.id JOIN chat_restrictions r ON r.revision=w.revision AND m.chat_id=r.chat_id
    WHERE ${liveMute} AND m.role='assistant' AND m.purpose='service_notice'
      AND m.id<t.upper_id AND m.id>@floor AND m.timestamp>@expired`,
    )
    .get({
      chat: scope.chatId,
      generation: scope.generation,
      now,
      reply,
      cutoff,
      floor: bounds.clearedThrough,
      expired: bounds.expiredThrough,
    }) as Mute | undefined;
}
