import { createHash, randomBytes } from 'node:crypto';
import type { Connection } from './connection';
import type { Storage } from './types';
import type { ChatId, UserId } from '../contracts/index';
import type { ServiceReply } from '../contracts/bot-service';
import type { OwnerMutation } from '../contracts/owner-commands';
import { StorageError } from './errors';

export interface OwnerRequestRow {
  id: number;
  owner_id: UserId;
  request_key: string;
  operation: string;
  fingerprint: string;
  chat_id: ChatId | null;
  generation: number | null;
  state: 'working' | 'pending' | 'shown' | 'done' | 'cancelled' | 'expired' | 'stale';
  ticket: string | null;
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
    claim(owner: UserId, request: OwnerMutation | import('../contracts/cabinet-bot').BudgetChange) {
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
    prepare(row: OwnerRequestRow, card: object, reference: string | null, expires: number | null) {
      const ticket = randomBytes(16).toString('hex');
      return connection.run((db) => {
        const changed = db
          .prepare(
            "UPDATE owner_command_requests SET state='pending',card=?,reference=?,ticket=?,expires_at=? WHERE id=? AND state='working'",
          )
          .run(JSON.stringify(card), reference, ticket, expires, row.id);
        if (!changed.changes) throw new StorageError('stale_scope');
        return ownerOutcome(get(row.owner_id, row.request_key)!);
      });
    },
    recoveryReceipt(op: import('./admin-recovery-store').RecoveryOperation) {
      const key = 'receipt.' + op.id;
      const text = `Операция ${op.id}. Участник ${op.userId} ${op.result === 'granted' ? 'назначен администратором бота' : 'уже имел явное назначение'} в беседе ${op.chatId}@${op.generation}.`;
      connection.run((db) =>
        db
          .prepare(
            `INSERT INTO owner_command_requests(owner_id,request_key,operation,chat_id,generation,fingerprint,state,card,ticket,reference,created_at)
        VALUES(?,?,'recovery_receipt',?,?,'','pending',?,?,?,?)
        ON CONFLICT(owner_id,request_key) DO UPDATE SET state='pending',card=excluded.card,ticket=excluded.ticket,reference=excluded.reference,expires_at=NULL,result=NULL WHERE owner_command_requests.state IN ('expired','stale')`,
          )
          .run(
            op.ownerId,
            key,
            op.chatId,
            op.generation,
            JSON.stringify({
              kind: 'receipt',
              title: 'Результат восстановления администратора',
              target: op.chatId + '@' + op.generation,
              consequences: text,
            }),
            randomBytes(16).toString('hex'),
            String(op.id),
            Date.now(),
          ),
      );
    },
    bindReference(row: OwnerRequestRow, value: string) {
      return connection.run((db) => {
        db.prepare(
          "UPDATE owner_command_requests SET reference=coalesce(reference,?) WHERE id=? AND state='working'",
        ).run(value, row.id);
        return get(row.owner_id, row.request_key)?.reference;
      });
    },
    expire(owner: UserId) {
      connection.run((db) =>
        db
          .prepare(
            "UPDATE owner_command_requests SET state='expired',card=NULL,reference=NULL WHERE owner_id=? AND state IN ('pending','shown') AND expires_at<=?",
          )
          .run(owner, Date.now()),
      );
    },
    next(owner: UserId) {
      return connection.run(
        (db) =>
          db
            .prepare(
              "SELECT * FROM owner_command_requests WHERE owner_id=? AND state IN ('pending','shown') ORDER BY id LIMIT 1",
            )
            .get(owner) as OwnerRequestRow | undefined,
      );
    },
    shown(row: OwnerRequestRow) {
      connection.run((db) =>
        db
          .prepare(
            "UPDATE owner_command_requests SET state='shown',expires_at=coalesce(expires_at,?) WHERE id=? AND state='pending'",
          )
          .run(Date.now() + 900000, row.id),
      );
    },
    finish(row: OwnerRequestRow, reply: ServiceReply, state: 'done' | 'cancelled' = 'done') {
      return connection.run((db) => {
        const result = db
          .prepare(
            'UPDATE owner_command_requests SET state=?,result=?,card=NULL,reference=NULL WHERE id=? AND state=?',
          )
          .run(state, JSON.stringify(reply), row.id, row.state);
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
