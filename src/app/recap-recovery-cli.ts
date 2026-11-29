import { openApplicationStorage } from './database-access';
import { lifecycleBackend } from '../storage/lifecycle-store';
import type { ChatId } from '../contracts/index';
import { openExisting, snapshotMetadata } from '../storage/database-backup';
import {
  recapRecoveryStore,
  recoveryPeriods,
  recoveryStatus,
  recoveryTimezone,
} from '../storage/recap-recovery-store';

export function readRecapRecovery(
  path: string,
  chatId: ChatId,
  generation: number,
  first: string,
  last: string,
) {
  const db = openExisting(path);
  try {
    if (snapshotMetadata(db)) throw new Error('untrusted_source');
    return db.transaction(() => {
      const timezone = recoveryTimezone(db, chatId, generation);
      if (!timezone) return undefined;
      return recoveryPeriods(first, last, timezone).map((period) =>
        recoveryStatus(db, chatId, generation, period),
      );
    })();
  } finally {
    db.close();
  }
}

export async function startRecapRecovery(
  path: string,
  chatId: ChatId,
  generation: number,
  first: string,
  last: string,
) {
  const storage = await openApplicationStorage(path);
  try {
    const life = lifecycleBackend(storage);
    const scope = life.current(chatId, true);
    if (scope.generation !== generation) return undefined;
    const settings = await storage.chats.get(scope);
    if (!settings?.enabled) return undefined;
    const periods = recoveryPeriods(first, last, settings.timezone);
    recapRecoveryStore(storage).enqueue(scope, periods);
    return life.transaction(scope, (db) =>
      periods.map((period) => recoveryStatus(db, chatId, generation, period)),
    );
  } finally {
    await storage.close();
  }
}
