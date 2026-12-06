import type { ConnectionScope } from '../contracts/index';
import type { Storage } from './types';
import { lifecycleBackend } from './lifecycle-store';
import { historySourcesVisible } from './history-retention-store';
import { readMessagePhotoMetadata } from './messages';

export function documentSources(storage: Storage) {
  const lifecycle = lifecycleBackend(storage);
  return {
    photo(scope: ConnectionScope, id: number) {
      return lifecycle.transaction(scope, (db) =>
        historySourcesVisible(db, scope.chatId, [id])
          ? readMessagePhotoMetadata(db, scope, id)
          : undefined,
      );
    },
    metadata(scope: ConnectionScope, id: number) {
      return lifecycle.transaction(scope, (db) => {
        if (!historySourcesVisible(db, scope.chatId, [id])) return;
        const row = db
          .prepare(
            `SELECT document_references AS refs,reply_has_document AS reply
          FROM message_documents WHERE message_id=? AND chat_id=? AND generation=?`,
          )
          .get(id, scope.chatId, scope.generation) as { refs: string; reply: number } | undefined;
        return (
          row && {
            refs: JSON.parse(row.refs) as readonly (string | null)[],
            reply: row.reply === 1,
          }
        );
      });
    },
    visible(scope: ConnectionScope, ids: readonly number[]) {
      try {
        return lifecycle.transaction(scope, (db) => historySourcesVisible(db, scope.chatId, ids));
      } catch {
        return false;
      }
    },
  };
}
