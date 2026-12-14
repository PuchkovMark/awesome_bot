import type { BackupSchedule } from '../storage/backup-control';

const day = 86_400_000;
const hour = 3_600_000;
export const retryBackupMs = 5 * 60_000;
export const busyBackupMs = 60_000;

export function backupDeadline(at: number) {
  return Math.floor(at / day) * day + 3 * hour;
}

/** Ручной снимок закрывает срок своих суток даже до 03:00. Сдвиг часов
 * назад не отменяет подтверждение, вперёд — не порождает очередь за все дни. */
export function backupWindow(
  now: number,
  previous: BackupSchedule | undefined,
  verifiedAt: number | null,
  damaged = false,
) {
  const today = backupDeadline(now);
  const due = now >= today ? today : today - day;
  const first = previous?.first ?? (verifiedAt === null ? today : backupDeadline(verifiedAt));
  const closed = Math.max(
    previous?.closedThrough ?? -1,
    verifiedAt === null ? -1 : backupDeadline(verifiedAt),
  );
  const schedule: BackupSchedule = {
    first,
    closedThrough: closed < 0 ? null : closed,
    retryAt: previous?.retryAt ?? null,
  };
  // Повреждение последнего снимка требует новой попытки, но не даёт
  // возобновить уже закрытые дни из прошлого после перевода часов.
  const missing = due >= first && (due > closed || (damaged && due === closed));
  const retryAt = schedule.retryAt;
  const waiting = retryAt !== null && retryAt > now && retryAt <= now + retryBackupMs;
  const nextAt = missing ? (waiting ? retryAt : now) : Math.max(first, closed + day, due + day);
  return { schedule, nextAt, create: missing && !waiting };
}

export function retryAt(now: number, outcome: string) {
  return (
    now +
    (outcome === 'backup_busy' || outcome === 'database_missing' ? busyBackupMs : retryBackupMs)
  );
}
