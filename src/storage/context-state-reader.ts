import type { LifecycleBackend } from './lifecycle-store';
import type { VersionBackend } from './version-store';
import type { ContextStateReader } from './context-types';
export function createContextStateReader(
  lifecycle: LifecycleBackend,
  versions: VersionBackend,
): ContextStateReader {
  return Object.freeze({
    async settings(scope) {
      return lifecycle.transaction(scope, (db) => {
        const row = db
          .prepare(
            'SELECT enabled,response_mode AS responseMode,timezone FROM chats WHERE chat_id=?',
          )
          .get(scope.chatId) as
          | { enabled: number; responseMode: 'silent' | 'normal' | 'active'; timezone: string }
          | undefined;
        return row ? Object.freeze({ ...row, enabled: row.enabled === 1 }) : null;
      });
    },
    async systemPrompt(scope) {
      return versions.systemPrompt(scope);
    },
    async persona(scope) {
      return lifecycle.transaction(scope, (db) => versions.persona(db, scope));
    },
  } satisfies ContextStateReader);
}
