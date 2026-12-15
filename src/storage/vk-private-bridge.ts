import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import { ownerVkStore } from './owner-vk-routing';
import type { Database } from 'better-sqlite3';
import type { Connection } from './connection';
import type { Storage } from './types';
import { StorageError } from './errors';

interface Link {
  epoch: string | null;
  boundary: number;
  stalled: number;
  code_hash: string | null;
  expires_at: number | null;
}
export interface BridgeRoute {
  cmid: number;
  epoch: string;
  route: 'harness' | 'pair';
  state: 'pending' | 'done' | 'cancelled' | 'unconfirmed';
}
export interface PendingTurn extends BridgeRoute {
  accepted_at: number;
  timed_out: number | null;
  issued: number;
  parts: number | null;
}
export interface BridgePart {
  send_id: number;
  started_at: number;
  received: number | null;
}
const connections = new WeakMap<Storage, Connection>();
export function registerVkPrivateBridge(storage: Storage, connection: Connection) {
  connections.set(storage, connection);
}
export const bridgeCodePattern = /^OC-[0-9a-f]{24}$/iu;
const digest = (value: string) => createHash('sha256').update(value.toUpperCase()).digest('hex');
export function privateBridgeStore(storage: Storage, community: number, peer: number) {
  const connection = connections.get(storage);
  if (!connection) throw new StorageError('unavailable');
  return privateBridgeConnection(connection, community, peer);
}

// Применяется в Пеньке перед первым чтением после перехода или восстановления.
// Командные квитанции и решения о пропусках остаются у получателя.
export function clearTransferredRoutes(storage: Storage, community: number, peer: number) {
  const connection = connections.get(storage);
  if (!connection) throw new StorageError('unavailable');
  connection.run((db) => {
    db.pragma('secure_delete=ON');
    const changes = db
      .transaction(() => {
        if (
          db
            .prepare('SELECT 1 FROM vk_private_links WHERE community<>? OR peer<>?')
            .get(community, peer)
        )
          throw new StorageError('stale_scope');
        db.exec(
          "UPDATE queue_lease SET token=NULL,expires_at=0,safety_ms=0 WHERE singleton=1 AND token GLOB 'vk-transfer:*'",
        );
        let rows = 0;
        for (const name of [
          'vk_private_deliveries',
          'vk_private_routes',
          'vk_owner_parts',
          'vk_owner_routes',
          'vk_private_links',
        ]) {
          rows += db
            .prepare('DELETE FROM ' + name + ' WHERE community=? AND peer=?')
            .run(community, peer).changes;
        }
        db.prepare(
          "UPDATE poll_checkpoints SET position=NULL,revision=revision+1 WHERE platform='vk' AND stream_id=? AND position IS NOT NULL AND position NOT LIKE 'gateway-gap:%'",
        ).run(String(community));
        return rows;
      })
      .immediate();
    if (changes) db.pragma('wal_checkpoint(TRUNCATE)');
  });
}

export function privateBridgeDatabase(db: Database, community: number, peer: number) {
  return privateBridgeConnection({ run: (work) => work(db), close() {} }, community, peer);
}

function privateBridgeConnection(connection: Connection, community: number, peer: number) {
  const key = [community, peer];
  const owner = ownerVkStore(connection, community, peer);
  function link() {
    return connection.run(
      (db) =>
        db
          .prepare(
            'SELECT epoch,boundary,stalled,code_hash,expires_at FROM vk_private_links WHERE community=? AND peer=?',
          )
          .get(...key) as Link | undefined,
    );
  }
  function receipt(cmid: number) {
    return connection.run(
      (db) =>
        db
          .prepare(
            'SELECT cmid,epoch,route,state FROM vk_private_routes WHERE community=? AND peer=? AND cmid=?',
          )
          .get(...key, cmid) as BridgeRoute | { route: 'bot' } | undefined,
    );
  }
  function pending() {
    return connection.run(
      (db) =>
        db
          .prepare(
            `SELECT cmid,epoch,route,state,accepted_at,timed_out,issued,parts FROM vk_private_routes
      JOIN vk_private_links USING(community,peer,epoch) WHERE community=? AND peer=? AND state='pending' ORDER BY cmid LIMIT 100`,
          )
          .all(...key) as PendingTurn[],
    );
  }
  function next() {
    return connection.run(
      (db) =>
        db
          .prepare(
            `SELECT cmid,epoch,route,state,accepted_at,timed_out,issued,parts FROM vk_private_routes
      JOIN vk_private_links USING(community,peer,epoch) WHERE community=? AND peer=? AND state='pending' ORDER BY cmid LIMIT 1`,
          )
          .get(...key) as PendingTurn | undefined,
    );
  }
  function hidden(cmid: number) {
    if (
      connection.run(
        (db) =>
          !!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='gateway_actions'").get() &&
          !!db
            .prepare("SELECT 1 FROM gateway_actions WHERE peer=? AND cmid=? AND role='harness'")
            .get(peer, cmid),
      )
    )
      return true;
    return connection.run(
      (db) =>
        !!db
          .prepare(
            `SELECT 1 FROM vk_private_routes WHERE community=? AND peer=? AND cmid=? AND route<>'bot'
        UNION ALL SELECT 1 FROM vk_private_deliveries WHERE community=? AND peer=? AND received=?
        UNION ALL SELECT 1 FROM vk_owner_routes WHERE community=? AND peer=? AND cmid=? AND step<>'bot'
        UNION ALL SELECT 1 FROM vk_owner_parts WHERE community=? AND peer=? AND received=? AND role<>'bot' LIMIT 1`,
          )
          .get(...key, cmid, ...key, cmid, ...key, cmid, ...key, cmid),
    );
  }
  return {
    community,
    peer,
    owner,
    link,
    receipt,
    next,
    pending,
    checked(epoch: string) {
      connection.run((db) =>
        db
          .prepare('UPDATE vk_private_links SET stalled=0 WHERE community=? AND peer=? AND epoch=?')
          .run(...key, epoch),
      );
    },
    issued(row: PendingTurn) {
      return connection.run(
        (db) =>
          db
            .prepare(
              "UPDATE vk_private_routes SET issued=1 WHERE community=? AND peer=? AND cmid=? AND epoch=? AND state='pending' AND timed_out IS NULL",
            )
            .run(...key, row.cmid, row.epoch).changes === 1,
      );
    },
    hasResult(cmid: number, epoch: string) {
      return connection.run(
        (db) =>
          !!db
            .prepare(
              'SELECT 1 FROM vk_private_routes WHERE community=? AND peer=? AND cmid=? AND epoch=? AND parts IS NOT NULL',
            )
            .get(...key, cmid, epoch),
      );
    },
    publishing(row: PendingTurn, parts: number) {
      return connection.run(
        (db) =>
          db
            .prepare(
              "UPDATE vk_private_routes SET parts=? WHERE community=? AND peer=? AND cmid=? AND epoch=? AND state='pending' AND timed_out IS NULL AND issued=1 AND (parts IS NULL OR parts=?)",
            )
            .run(parts, ...key, row.cmid, row.epoch, parts).changes === 1,
      );
    },
    expire(row: Pick<PendingTurn, 'cmid' | 'epoch'>, at: number) {
      connection.run((db) =>
        db
          .transaction(() => {
            const result = db
              .prepare(
                "UPDATE vk_private_routes SET timed_out=? WHERE community=? AND peer=? AND cmid=? AND epoch=? AND state='pending' AND timed_out IS NULL",
              )
              .run(at, ...key, row.cmid, row.epoch);
            if (result.changes)
              db.prepare(
                'UPDATE vk_private_links SET stalled=1 WHERE community=? AND peer=? AND epoch=?',
              ).run(...key, row.epoch);
          })
          .immediate(),
      );
    },
    issue() {
      const code = 'OC-' + randomBytes(12).toString('hex');
      const expiresAt = Date.now() + 600_000;
      connection.run((db) =>
        db
          .prepare(
            `INSERT INTO vk_private_links(community,peer,code_hash,expires_at) VALUES(?,?,?,?)
        ON CONFLICT(community,peer) DO UPDATE SET code_hash=excluded.code_hash,expires_at=excluded.expires_at`,
          )
          .run(...key, digest(code), expiresAt),
      );
      return { code, expiresAt };
    },
    detach() {
      connection.run((db) =>
        db
          .transaction(() => {
            db.prepare(
              "UPDATE vk_private_routes SET state='cancelled' WHERE community=? AND peer=? AND state='pending'",
            ).run(...key);
            db.prepare(
              `UPDATE vk_owner_routes SET step='cancelled',version='',thread=NULL,question=NULL,projects=NULL WHERE community=? AND peer=?`,
            ).run(...key);
            db.prepare(
              'UPDATE vk_owner_parts SET thread=NULL,question=NULL,fingerprint=NULL WHERE community=? AND peer=?',
            ).run(...key);
            db.prepare(
              'UPDATE vk_private_links SET epoch=NULL,route_key=NULL,stalled=0,code_hash=NULL,expires_at=NULL WHERE community=? AND peer=?',
            ).run(...key);
          })
          .immediate(),
      );
    },
    decide(
      message: { peerId: number; authorId: number; cmid: number; text: string; plain: boolean },
      ready: boolean,
    ): 'bot' | 'harness' | 'owner' {
      if (message.peerId !== peer || message.authorId !== peer) return 'bot';
      return connection.run((db) =>
        db
          .transaction((): 'bot' | 'harness' | 'owner' => {
            if (owner.get(message.cmid)) return 'owner';
            const previous = receipt(message.cmid);
            if (previous) return previous.route === 'bot' ? 'bot' : 'harness';
            let state = link();
            let route: 'pair' | 'bot' = 'bot';
            if (message.plain && bridgeCodePattern.test(message.text)) {
              if (
                !state?.code_hash ||
                state.expires_at! <= Date.now() ||
                !ready ||
                digest(message.text) !== state.code_hash
              ) {
                if (state)
                  db.prepare(
                    "INSERT INTO vk_private_routes(community,peer,cmid,epoch,route,state) VALUES(?,?,?,?,'pair','cancelled')",
                  ).run(...key, message.cmid, state.epoch);
                return 'harness';
              }
              const epoch = state.epoch ?? randomUUID();
              db.prepare(
                'UPDATE vk_private_links SET epoch=?,route_key=coalesce(route_key,randomblob(32)),boundary=?,code_hash=NULL,expires_at=NULL WHERE community=? AND peer=?',
              ).run(epoch, state.epoch ? state.boundary : message.cmid, ...key);
              state = link();
              route = 'pair';
            } else if (state?.epoch && message.cmid > state.boundary) return 'owner';
            if (state)
              db.prepare(
                'INSERT INTO vk_private_routes(community,peer,cmid,epoch,route,state,accepted_at) VALUES(?,?,?,?,?,?,?)',
              ).run(
                ...key,
                message.cmid,
                state.epoch,
                route,
                route === 'bot' ? 'done' : 'pending',
                route === 'bot' ? null : Date.now(),
              );
            return route === 'bot' ? 'bot' : 'harness';
          })
          .immediate(),
      );
    },
    // В привязанной личке отсутствие записи не даёт права читать исходник.
    // Квитанции скрытых частей могут ещё ожидать сверки.
    visible(cmid: number) {
      const state = link();
      if (!state?.boundary || cmid < state.boundary) return !hidden(cmid);
      if (hidden(cmid)) return false;
      if (receipt(cmid)?.route === 'bot') return true;
      return connection.run(
        (db) =>
          !!db
            .prepare(
              "SELECT 1 FROM vk_owner_parts WHERE community=? AND peer=? AND received=? AND role='bot'",
            )
            .get(...key, cmid),
      );
    },
    hidden,
    part(cmid: number, part: number) {
      return connection.run((db) =>
        db
          .transaction(() => {
            const read = db.prepare(
              'SELECT send_id,started_at,received FROM vk_private_deliveries WHERE community=? AND peer=? AND cmid=? AND part=?',
            );
            const args = [...key, cmid, part];
            const existing = read.get(...args) as BridgePart | undefined;
            if (existing) return existing;
            const insert = db.prepare(
              'INSERT OR IGNORE INTO vk_private_deliveries(community,peer,cmid,part,send_id,started_at) VALUES(?,?,?,?,?,?)',
            );
            const occupied = db.prepare(
              'SELECT 1 FROM vk_owner_parts WHERE community=? AND peer=? AND send_id=?',
            );
            let id: number;
            do {
              id = randomInt(1, 0x80000000);
            } while (occupied.get(...key, id) || !insert.run(...args, id, 0).changes);
            return read.get(...args) as BridgePart;
          })
          .immediate(),
      );
    },
    startPart(cmid: number, part: number) {
      connection.run((db) =>
        db
          .prepare(
            'UPDATE vk_private_deliveries SET started_at=? WHERE community=? AND peer=? AND cmid=? AND part=? AND started_at=0',
          )
          .run(Date.now(), ...key, cmid, part),
      );
    },
    uncertain(cmid: number, epoch: string) {
      connection.run((db) =>
        db
          .prepare(
            "UPDATE vk_private_routes SET state='unconfirmed' WHERE community=? AND peer=? AND cmid=? AND epoch=? AND state='pending'",
          )
          .run(...key, cmid, epoch),
      );
    },
    delivered(cmid: number, part: number, received: number) {
      connection.run((db) =>
        db
          .prepare(
            'UPDATE vk_private_deliveries SET received=? WHERE community=? AND peer=? AND cmid=? AND part=? AND received IS NULL',
          )
          .run(received, ...key, cmid, part),
      );
    },
    finish(cmid: number, epoch: string) {
      connection.run((db) =>
        db
          .prepare(
            "UPDATE vk_private_routes SET state='done' WHERE community=? AND peer=? AND cmid=? AND epoch=? AND state='pending'",
          )
          .run(...key, cmid, epoch),
      );
    },
  };
}
export type PrivateBridgeStore = ReturnType<typeof privateBridgeStore>;
