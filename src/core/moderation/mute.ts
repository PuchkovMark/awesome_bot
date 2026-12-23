import type { ConnectionScope, IncomingMessage, UserId } from '../../contracts/index';
import { lifecycleBackend } from '../../storage/lifecycle-store';
import { controlHash } from '../../storage/cabinet-control-requests';
import {
  recordModeration,
  reserveAttempt,
  restriction,
  type Restriction,
} from '../../storage/chat-restrictions';
import { currentRestriction, warn, type Enforcement } from './ban';

import type { Storage } from '../../storage/types';
export function restricted(
  storage: Storage,
  scope: ConnectionScope,
  user: UserId,
  kind: Restriction['kind'],
  at: number,
  now = Date.now(),
) {
  return lifecycleBackend(storage).transaction(scope, (db) => {
    const active = restriction(db, scope, user, kind, now);
    return active && at >= active.start && (active.until === null || at < active.until)
      ? active
      : undefined;
  });
}

export function muteHandler(opts: Enforcement, signal: AbortSignal) {
  return (scope: ConnectionScope, message: IncomingMessage) => {
    if (!message.isGroupChat || message.isBot === true) return;
    const { userId: user, messageId, timestamp } = message;
    const row = restricted(opts.storage, scope, user, 'mute', timestamp, opts.clock());
    if (!row) return;
    const current = () => currentRestriction(opts, scope, row, signal);
    const id = controlHash([row.revision, messageId]);
    // Вызывается синхронно из решения о маршруте в транзакции записи входа.
    return () => {
      if (
        !current() ||
        !lifecycleBackend(opts.storage).transaction(scope, (db) => reserveAttempt(db, row, id))
      )
        return;
      return async () => {
        if (!current()) return;
        const outcome =
          (await opts
            .moderate?.(scope, { kind: 'delete', id, user, messageId, timestamp }, current, signal)
            .catch(() => 'unknown' as const)) ?? 'rejected';
        if (!current()) return;
        lifecycleBackend(opts.storage).transaction(scope, (db) =>
          recordModeration(db, row.revision, outcome),
        );

        if (outcome === 'confirmed') await warn(opts, scope, row, id, signal);
      };
    };
  };
}
