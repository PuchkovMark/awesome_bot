import type { Database } from 'better-sqlite3';
import type { ConnectionScope } from '../contracts/lifecycle';
import { historySourcesVisible } from './history-retention-store';
import { privateNumber } from './private-context-scope';

// Контекст получает только чтение через уже выданную область. Управление
// разговорами и выдача полномочий остаются за пределами этого модуля.
export const dimensions = 'chat_id=@chatId AND generation=@generation AND number=@number';

export function noteFor(db: Database, scope: ConnectionScope, number: number, cutoff: number) {
  const note = db
    .prepare(
      'SELECT id,text,through_id AS through FROM private_context_notes WHERE ' +
        dimensions +
        ' AND through_id<@cutoff',
    )
    .get({ ...scope, number, cutoff }) as { id: number; text: string; through: number } | undefined;
  if (!note) return;
  const sources = db
    .prepare('SELECT message_id FROM private_note_sources WHERE note_id=? ORDER BY message_id')
    .pluck()
    .all(note.id) as number[];
  return sources.length && historySourcesVisible(db, scope.chatId, sources)
    ? { ...note, sources }
    : undefined;
}

export function privateMemory(db: Database, scope: ConnectionScope, id: number) {
  const number = privateNumber(db, scope);
  if (number === null || !historySourcesVisible(db, scope.chatId, [id])) return;
  const note = noteFor(db, scope, number, id);
  if (!note) return;
  return {
    through: note.through,
    sources: note.sources,
    field: ',"conversation":' + JSON.stringify({ summary: note.text }),
  };
}
