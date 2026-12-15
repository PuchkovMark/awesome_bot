import type { Storage } from './types';
import type { ConnectionScope } from '../contracts/index';
import { lifecycleBackend } from './lifecycle-store';
import { readChatControl } from './chat-control-store';
import { historySourcesVisible } from './history-retention-store';
export function actionsAllowed(
  storage: Storage,
  scope: ConnectionScope,
  ids: readonly number[] = [],
) {
  try {
    return lifecycleBackend(storage).transaction(scope, (db) => {
      const state = readChatControl(db, scope.chatId);
      return (
        state.enabled &&
        state.mode !== 'silent' &&
        (state.pausedUntil ?? 0) <= Date.now() &&
        historySourcesVisible(db, scope.chatId, [...new Set(ids)])
      );
    });
  } catch {
    return false;
  }
}
