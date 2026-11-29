import type { ChatId } from '../contracts/index';
import { openExisting, snapshotMetadata } from '../storage/database-backup';
import { recoveryPeriods, recoveryStatus, recoveryTimezone } from '../storage/recap-recovery-store';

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
