import { createHash } from 'node:crypto';
import type { Connection } from './connection';
import type { Storage } from './types';
import type { UserId } from '../contracts/index';
import type { ServiceReply } from '../contracts/bot-service';
import type { OwnerMutation } from '../contracts/owner-commands';
import { StorageError } from './errors';

export interface OwnerRequestRow {
  id: number;
  owner_id: UserId;
  request_key: string;
  operation: string;
  fingerprint: string;
  chat_id: string | null;
  generation: number | null;
  state: 'working' | 'pending' | 'shown' | 'done' | 'cancelled' | 'expired' | 'stale';
  card: string | null;
  reference: string | null;
  expires_at: number | null;
  result: string | null;
  created_at: number;
}
export function ownerOutcome(row: OwnerRequestRow): ServiceReply {
  if (row.result) return JSON.parse(row.result) as ServiceReply;
  if (row.state === 'stale' || row.state === 'expired')
    return { ok: false, error: 'stale_request' };
  return { ok: true, value: { requestId: row.request_key, state: row.state } };
}
function createStore(connection: Connection) {
  function get(owner: UserId, key: string) {
    return connection.run(
      (db) =>
        db
          .prepare('SELECT * FROM owner_command_requests WHERE owner_id=? AND request_key=?')
          .get(owner, key) as OwnerRequestRow | undefined,
    );
  }
  return {
    get,
    claim(owner: UserId, request: OwnerMutation) {
      const fingerprint = createHash('sha256')
        .update(
          JSON.stringify(Object.entries(request).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
        )
        .digest('hex');
      return connection.run((db) =>
        db
          .transaction(() => {
            db.prepare(
              `INSERT INTO owner_command_requests(owner_id,request_key,operation,chat_id,generation,fingerprint,created_at)
          VALUES(?,?,?,?,?,?,?) ON CONFLICT(owner_id,request_key) DO NOTHING`,
            ).run(
              owner,
              request.requestId,
              request.operation,
              'chatId' in request ? request.chatId : null,
              'generation' in request ? request.generation : null,
              fingerprint,
              Date.now(),
            );
            const row = get(owner, request.requestId)!;
            return row.fingerprint === fingerprint ? row : null;
          })
          .immediate(),
      );
    },
    atomic<T>(work: () => T): T {
      return connection.run((db) => db.transaction(work).immediate());
    },
    finish(row: OwnerRequestRow, reply: ServiceReply) {
      return connection.run((db) => {
        const result = db
          .prepare(
            "UPDATE owner_command_requests SET state='done',result=?,card=NULL,reference=NULL WHERE id=? AND state=?",
          )
          .run(JSON.stringify(reply), row.id, row.state);
        if (!result.changes) throw new StorageError('stale_scope');
        return reply;
      });
    },
  };
}
export type OwnerCommandsStore = ReturnType<typeof createStore>;
const stores = new WeakMap<Storage, OwnerCommandsStore>();
export function registerOwnerCommands(storage: Storage, connection: Connection) {
  stores.set(storage, createStore(connection));
}
export function ownerCommandsStore(storage: Storage) {
  const store = stores.get(storage);
  if (!store) throw new StorageError('unavailable');
  return store;
}
