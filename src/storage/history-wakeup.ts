import type { Database } from 'better-sqlite3';
const listeners = new WeakMap<Database, () => void>();
export function watchHistory(db: Database, wake: () => void) {
  listeners.set(db, wake);
}
export function historyAppended(db: Database) {
  listeners.get(db)?.();
}
