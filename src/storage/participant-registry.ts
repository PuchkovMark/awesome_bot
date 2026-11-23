import type { Database } from 'better-sqlite3';
import type { ConnectionScope } from '../contracts/index';
import type { LifecycleBackend } from './lifecycle-store';
import type { ParticipantRecord } from './participant-types';
import type { Storage } from './types';

interface SyncRow {
  readonly revision: number;
  readonly lastAttemptAt: number | null;
  readonly lastAttemptComplete: 0 | 1 | null;
  readonly lastCompleteStartedAt: number | null;
  readonly lastCompleteAt: number | null;
  readonly needsSync: 0 | 1;
}

export function participantSync(db: Database, scope: ConnectionScope): SyncRow {
  return (
    (db
      .prepare(
        `SELECT revision,last_attempt_at AS lastAttemptAt,last_attempt_complete AS lastAttemptComplete,
      last_complete_started_at AS lastCompleteStartedAt,last_complete_at AS lastCompleteAt,needs_sync AS needsSync
      FROM participant_sync WHERE chat_id=? AND generation=?`,
      )
      .get(scope.chatId, scope.generation) as SyncRow | undefined) ?? {
      revision: 0,
      lastAttemptAt: null,
      lastAttemptComplete: null,
      lastCompleteStartedAt: null,
      lastCompleteAt: null,
      needsSync: 1,
    }
  );
}

export function createParticipantRegistry(lifecycle: LifecycleBackend) {
  return {
    read(scope: ConnectionScope) {
      return lifecycle.transaction(scope, (db) => {
        const meta = participantSync(db, scope);
        const participants = db
          .prepare(
            `SELECT chat_id AS chatId,user_id AS userId,joined_at AS joinedAt,role,
          role_observed_at AS roleObservedAt,status,status_observed_at AS statusObservedAt,
          last_seen_at AS lastSeenAt FROM chat_participants WHERE chat_id=? ORDER BY user_id`,
          )
          .all(scope.chatId) as ParticipantRecord[];
        return {
          ...meta,
          lastAttemptComplete:
            meta.lastAttemptComplete === null ? null : meta.lastAttemptComplete === 1,
          needsSync: meta.needsSync === 1,
          participants,
        };
      });
    },
  };
}

const registries = new WeakMap<Storage, ReturnType<typeof createParticipantRegistry>>();
export function registerParticipantRegistry(
  storage: Storage,
  registry: ReturnType<typeof createParticipantRegistry>,
) {
  registries.set(storage, registry);
}

export function participantRegistryStore(storage: Storage) {
  const registry = registries.get(storage);
  if (!registry) throw new TypeError('Participant registry: unavailable');
  return registry;
}
