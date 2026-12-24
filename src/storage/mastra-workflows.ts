import type { ConnectionScope } from '../contracts/index';
import { lifecycleBackend } from './lifecycle-store';

// Исходная строка и её источники остаются единственным владельцем состояния.
// После удаления исходного сообщения представление теряет запись вместе со сводкой.
export function recapWorkflows(storage: object) {
  const life = lifecycleBackend(storage);
  return {
    owned(scope: ConnectionScope, id: number, token: string, now: number) {
      return life.transaction(
        scope,
        (db) =>
          !!db
            .prepare(
              "SELECT 1 FROM mastra_recap_workflows WHERE id=? AND chat_id=? AND generation=? AND access='recap' AND step='claimed' AND claim=? AND claimed_until>?",
            )
            .get(id, scope.chatId, scope.generation, token, now),
      );
    },
    saved(scope: ConnectionScope, id: number, count: number) {
      return life.transaction(
        scope,
        (db) =>
          !!db
            .prepare(
              "SELECT 1 FROM mastra_recap_workflows WHERE id=? AND chat_id=? AND generation=? AND access='recap' AND step='saved' AND source_count=?",
            )
            .get(id, scope.chatId, scope.generation, count),
      );
    },
  };
}
