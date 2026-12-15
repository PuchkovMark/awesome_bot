import { randomInt } from 'node:crypto';
import type { Database } from 'better-sqlite3';

export type ReceiptState = 'issued' | 'accepted' | 'missed' | 'notice' | 'sent' | 'uncertain';
type Entry = { state: ReceiptState; send_id: number | null; stamp: number };
export function gatewayReceipts(db: Database, now: () => number = Date.now) {
  const get = db.prepare('SELECT state,send_id,stamp FROM gateway_receipts WHERE key=?');
  const insert = db.prepare(
    'INSERT OR IGNORE INTO gateway_receipts(key,state,stamp,send_id) VALUES(?,?,?,?)',
  );
  const update = db.prepare('UPDATE gateway_receipts SET state=? WHERE key=? AND state=?');
  const find = (key: string) => get.get(key) as Entry | undefined;
  return {
    find,
    begin(key: string, state: ReceiptState) {
      const sendId = state === 'notice' ? randomInt(1, 0x80000000) : null;
      return insert.run(key, state, now(), sendId).changes === 1;
    },
    change(key: string, expected: ReceiptState, next: ReceiptState) {
      return update.run(next, key, expected).changes === 1;
    },
    cleanup() {
      // Неопределённый результат должен пережить потерю позиции.
      const cutoff = now() - 30 * 86400000;
      db.prepare(
        "DELETE FROM gateway_receipts WHERE stamp<? AND state IN ('accepted','missed','sent')",
      ).run(cutoff);
      db.prepare('DELETE FROM gateway_uploads WHERE created<?').run(cutoff);
      db.prepare('DELETE FROM gateway_clients WHERE stamp<?').run(now() - 3_600_000);
      db.prepare('DELETE FROM gateway_choices WHERE expires IS NOT NULL AND expires<=?').run(now());
    },
  };
}
