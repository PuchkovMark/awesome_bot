import type { Database } from 'better-sqlite3';
import type { ConnectionScope } from '../contracts/index';
export function updatePublishedText(
  db: Database,
  scope: ConnectionScope,
  id: number,
  text: string,
) {
  db.prepare(
    "UPDATE messages SET text=? WHERE chat_id=? AND id=? AND role='assistant' AND purpose='conversation'",
  ).run(text, scope.chatId, id);
  // Индекс переписки обновляют триггеры messages. Производные сводки требуют новой сборки.
  db.prepare(
    'DELETE FROM chat_summaries WHERE id IN (SELECT summary_id FROM chat_summary_sources WHERE message_id=?)',
  ).run(id);
}
