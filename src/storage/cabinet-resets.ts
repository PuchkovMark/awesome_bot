import { randomUUID } from 'node:crypto';
import type { Connection } from './connection';
import type { Storage } from './types';
import type { ResetQuery, ResetCard } from '../contracts/cabinet-bot';
import type { UserId } from '../contracts/identifiers';
import { StorageError } from './errors';

const connections = new WeakMap<Storage, Connection>();
export function registerCabinetResets(storage: Storage, connection: Connection) {
  connections.set(storage, connection);
}
export function cabinetResets(
  storage: Storage,
  owner: UserId,
  binding: string,
  query: ResetQuery,
  commitReset: (commit: () => void) => void,
): ResetCard {
  const connection = connections.get(storage);
  if (!connection) throw new StorageError('unavailable');
  return connection.run((db) => {
    const now = Date.now();
    const { requestId, chatId, generation, revision } = query;
    const stale = (): never => {
      throw new StorageError('stale_scope');
    };
    const current = () =>
      !!db
        .prepare(
          "SELECT 1 FROM chat_connections WHERE chat_id=? AND generation=? AND revision=? AND state='uncertain'",
        )
        .get(chatId, generation, revision);
    // Подготовленные и завершённые карточки живут до окончания окна сверки.
    db.prepare('DELETE FROM cabinet_resets WHERE expires_at<?').run(now - 30 * 86_400_000);
    if (query.operation === 'prepare_reset' && current())
      db.prepare(
        "INSERT INTO cabinet_resets VALUES(?,?,?,?,?,?,?,'prepared',?) ON CONFLICT DO NOTHING",
      ).run(owner, requestId, binding, chatId, generation, revision, randomUUID(), now + 900_000);
    const row = db
      .prepare(
        'SELECT ticket,state,expires_at AS expiresAt FROM cabinet_resets WHERE owner=? AND request_id=? AND binding=? AND chat_id=? AND generation=? AND revision=?',
      )
      .get(owner, requestId, binding, chatId, generation, revision) as ResetCard | undefined;
    if (!row || ('ticket' in query && row.ticket !== query.ticket)) return stale();
    if (row.state === 'confirmed' || row.state === 'cancelled') {
      if (
        (query.operation === 'confirm_reset' && row.state !== 'confirmed') ||
        (query.operation === 'cancel_reset' && row.state !== 'cancelled')
      )
        return stale();
      return row;
    }
    if (!current() || row.expiresAt <= now) return stale();
    if (query.operation === 'show_reset' && row.state === 'prepared') {
      row.state = 'shown';
      row.expiresAt = now + 900_000;
      db.prepare(
        "UPDATE cabinet_resets SET state='shown',expires_at=? WHERE owner=? AND request_id=?",
      ).run(row.expiresAt, owner, requestId);
    }
    if (query.operation === 'confirm_reset' || query.operation === 'cancel_reset') {
      if (row.state !== 'shown') return stale();
      const state = query.operation === 'confirm_reset' ? 'confirmed' : 'cancelled';
      const finish = () => {
        if (
          !db
            .prepare(
              "UPDATE cabinet_resets SET state=? WHERE owner=? AND request_id=? AND state='shown' AND expires_at>?",
            )
            .run(state, owner, requestId, Date.now()).changes
        )
          return stale();
      };
      if (state === 'confirmed') commitReset(finish);
      else finish();
      row.state = state;
    }
    return row;
  });
}
