import { createHmac, randomInt } from 'node:crypto';
import type { Connection } from './connection';

export type Assistant = 'harness' | 'bot' | 'codex';
export interface OwnerRoute {
  cmid: number;
  epoch: string;
  version: string;
  revision: number;
  expires: number;
  step:
    | 'ask'
    | 'offer'
    | 'project'
    | 'bot'
    | 'harness'
    | 'codex'
    | 'issued'
    | 'done'
    | 'cancelled'
    | 'none'
    | 'uncertain'
    | 'invalid'
    | 'closed'
    | 'control';
  target: Assistant | null;
  candidate: Assistant | null;
  reply_author: Assistant | null;
  thread: string | null;
  question: string | null;
  projects: string | null;
  selection: number | null;
  original: number | null;
}

export interface OwnerPart {
  role: Assistant | 'service';
  harnessInput?: number;
  part_count?: number | null;
  fingerprint?: string | null;
  prompt?: number | null;
  revision?: number | null;
  thread?: string | null;
  question?: string | null;
}
interface Delivery extends OwnerPart {
  send_id: number;
  started_at: number;
  received: number | null;
}

export function ownerVkStore(connection: Connection, community: number, peer: number) {
  const key = { community, peer };
  function get(cmid: number) {
    return connection.run(
      (db) =>
        db
          .prepare('SELECT * FROM vk_owner_routes WHERE community=? AND peer=? AND cmid=?')
          .get(community, peer, cmid) as OwnerRoute | undefined,
    );
  }
  function current(epoch: string) {
    return connection.run(
      (db) =>
        !!db
          .prepare('SELECT 1 FROM vk_private_links WHERE community=? AND peer=? AND epoch=?')
          .get(community, peer, epoch),
    );
  }
  function record(row: OwnerRoute) {
    return connection.run(
      (db) =>
        db
          .prepare(
            `INSERT OR IGNORE INTO vk_owner_routes
      (community,peer,cmid,epoch,version,revision,expires,step,target,candidate,reply_author,thread,question,projects,selection,original)
      VALUES (@community,@peer,@cmid,@epoch,@version,@revision,@expires,@step,@target,@candidate,@reply_author,@thread,@question,@projects,@selection,@original)`,
          )
          .run({ ...key, ...row }).changes === 1,
    );
  }
  function update(row: OwnerRoute, previous: OwnerRoute) {
    return connection.run(
      (db) =>
        db
          .prepare(
            `UPDATE vk_owner_routes SET
      revision=@revision,expires=@expires,step=@step,target=@target,candidate=@candidate,reply_author=@reply_author,
      thread=@thread,question=@question,projects=@projects,selection=@selection
      WHERE community=@community AND peer=@peer AND cmid=@cmid AND epoch=@epoch AND revision=@prior AND step=@expected`,
          )
          .run({ ...key, ...row, prior: previous.revision, expected: previous.step }).changes === 1,
    );
  }
  function save(row: OwnerRoute, previous?: OwnerRoute, answer?: OwnerRoute) {
    return connection.run((db) =>
      db
        .transaction(() => {
          if (!current(row.epoch)) return false;
          if (
            answer &&
            (get(answer.cmid) ||
              db
                .prepare('SELECT 1 FROM vk_private_routes WHERE community=? AND peer=? AND cmid=?')
                .get(community, peer, answer.cmid))
          )
            return false;
          if (!(previous ? update(row, previous) : record(row))) return false;
          if (answer && !record(answer)) throw Error('owner_route_conflict');
          if (previous?.step === 'bot' && (row.step === 'offer' || row.step === 'none')) {
            // Шлюз доказал отказ до выдачи. Убираем допуск на чтение
            // исходника у Пенька до нового адресного согласия.
            db.prepare(
              "DELETE FROM vk_private_routes WHERE community=? AND peer=? AND cmid=? AND epoch=? AND route='bot' AND state='done'",
            ).run(community, peer, row.cmid, row.epoch);
          }
          // Разрешается заменить лишь невыданный ход, чей срок уже истёк.
          if (
            previous?.step === 'harness' &&
            (row.step === 'offer' || row.step === 'none' || row.step === 'uncertain')
          ) {
            const closed = db
              .prepare(
                `UPDATE vk_private_routes SET state='done'
              WHERE community=? AND peer=? AND cmid=? AND epoch=? AND state='pending'
                AND route='harness' AND timed_out IS NOT NULL AND (parts IS NULL OR ?=1) AND issued=?`,
              )
              .run(
                community,
                peer,
                row.cmid,
                row.epoch,
                Number(row.step === 'uncertain'),
                Number(row.step === 'uncertain'),
              );
            if (!closed.changes) throw Error('owner_timeout_conflict');
          }
          // Обычная очередь моста видит лишь уже разрешённые сообщения.
          if (row.step === 'harness' || row.step === 'bot') {
            const dispatched = db
              .prepare(
                `INSERT INTO vk_private_routes(community,peer,cmid,epoch,route,state,accepted_at)
        VALUES(?,?,?,?,?,?,?) ON CONFLICT(community,peer,cmid) DO UPDATE SET route=excluded.route,
        state=excluded.state,accepted_at=excluded.accepted_at,timed_out=NULL
        WHERE epoch=excluded.epoch AND state='done' AND route='harness' AND issued=0 AND timed_out IS NOT NULL AND parts IS NULL`,
              )
              .run(
                community,
                peer,
                row.cmid,
                row.epoch,
                row.step,
                row.step === 'bot' ? 'done' : 'pending',
                row.step === 'bot' ? null : Math.min(Date.now(), row.expires - 600_000),
              );
            if (!dispatched.changes) throw Error('owner_dispatch_conflict');
          }
          return true;
        })
        .immediate(),
    );
  }
  return {
    get,
    current,
    save,
    digest(epoch: string, value: string) {
      return connection.run((db) => {
        const secret = db
          .prepare(
            'SELECT route_key FROM vk_private_links WHERE community=? AND peer=? AND epoch=?',
          )
          .pluck()
          .get(community, peer, epoch);
        if (!Buffer.isBuffer(secret)) throw Error('owner_link_expired');
        return createHmac('sha256', secret).update(value).digest('hex');
      });
    },
    pending() {
      return connection.run(
        (db) =>
          db
            .prepare(
              `SELECT r.* FROM vk_owner_routes r JOIN vk_private_links USING(community,peer,epoch)
      WHERE community=? AND peer=? AND step IN ('ask','offer','project','codex','issued','none','uncertain','invalid','closed')
      ORDER BY cmid`,
            )
            .all(community, peer) as OwnerRoute[],
      );
    },
    author(epoch: string, received: number): OwnerPart | undefined {
      if (!current(epoch)) return;
      return connection.run((db) => {
        const result = db
          .prepare(
            `SELECT role,prompt,revision,thread,question FROM vk_owner_parts
          WHERE community=? AND peer=? AND epoch=? AND received=?`,
          )
          .get(community, peer, epoch, received) as OwnerPart | undefined;
        const old = db
          .prepare(
            `SELECT r.cmid FROM vk_private_deliveries d JOIN vk_private_routes r USING(community,peer,cmid)
          WHERE community=? AND peer=? AND r.epoch=? AND d.received=? AND r.route IN ('harness','pair') LIMIT 2`,
          )
          .all(community, peer, epoch, received) as { cmid: number }[];
        const control = db.prepare("SELECT 1 FROM sqlite_schema WHERE name='gateway_actions'").get()
          ? (db
              .prepare(
                `SELECT a.target,a.purpose,
                  (SELECT x.content FROM gateway_actions x
                    WHERE x.peer=a.peer AND x.epoch=a.epoch AND x.role=a.role AND x.purpose=a.purpose
                      AND x.cmid=a.cmid AND x.state='confirmed' ORDER BY x.revision DESC LIMIT 1) AS fingerprint
                FROM gateway_actions a WHERE a.peer=? AND a.epoch=? AND a.role='harness'
                  AND a.purpose IN ('status','question') AND a.kind='publish'
                  AND a.cmid=? AND a.state='confirmed'`,
              )
              .get(peer, epoch, received) as
              { target: number; purpose: string; fingerprint: string } | undefined)
          : undefined;
        if (control)
          return !old.length && !result
            ? {
                role: 'harness',
                harnessInput: control.target,
                question: control.purpose,
                fingerprint: control.fingerprint,
              }
            : undefined;
        if (old.length)
          return !result && old.length === 1
            ? { role: 'harness', harnessInput: old[0]!.cmid }
            : undefined;
        return result;
      });
    },
    parts(epoch: string, source: string) {
      if (!current(epoch)) return [];
      return connection.run(
        (db) =>
          db
            .prepare(
              `SELECT * FROM vk_owner_parts WHERE community=? AND peer=? AND epoch=? AND source=? ORDER BY part`,
            )
            .all(community, peer, epoch, source) as Delivery[],
      );
    },
    reserve(epoch: string, source: string, part: number, info: OwnerPart, requested?: number) {
      return connection.run((db) =>
        db
          .transaction(() => {
            if (!current(epoch)) return;
            const args = [community, peer, epoch, source, part];
            const read = db.prepare(
              'SELECT * FROM vk_owner_parts WHERE community=? AND peer=? AND epoch=? AND source=? AND part=?',
            );
            const prior = read.get(...args) as Delivery | undefined;
            if (prior) {
              if (
                prior.role !== info.role ||
                prior.part_count !== (info.part_count ?? null) ||
                prior.fingerprint !== (info.fingerprint ?? null) ||
                prior.thread !== (info.thread ?? null) ||
                prior.question !== (info.question ?? null) ||
                prior.prompt !== (info.prompt ?? null) ||
                prior.revision !== (info.revision ?? null)
              )
                return;
              return prior;
            }
            const occupied =
              db.prepare(`SELECT 1 FROM vk_private_deliveries WHERE community=? AND peer=? AND send_id=?
          UNION ALL SELECT 1 FROM vk_owner_parts WHERE community=? AND peer=? AND send_id=? LIMIT 1`);
            let id = requested ?? randomInt(1, 0x80000000);
            while (occupied.get(community, peer, id, community, peer, id)) {
              if (requested) return;
              id = randomInt(1, 0x80000000);
            }
            db.prepare(
              `INSERT INTO vk_owner_parts(community,peer,epoch,source,part,send_id,started_at,role,prompt,revision,thread,question,part_count,fingerprint)
          VALUES(?,?,?,?,?,?,0,?,?,?,?,?,?,?)`,
            ).run(
              ...args,
              id,
              info.role,
              info.prompt ?? null,
              info.revision ?? null,
              info.thread ?? null,
              info.question ?? null,
              info.part_count ?? null,
              info.fingerprint ?? null,
            );
            return read.get(...args) as Delivery;
          })
          .immediate(),
      );
    },
    start(epoch: string, id: number) {
      return connection.run(
        (db) =>
          current(epoch) &&
          db
            .prepare(
              `UPDATE vk_owner_parts SET started_at=?
      WHERE community=? AND peer=? AND epoch=? AND send_id=? AND started_at=0`,
            )
            .run(Date.now(), community, peer, epoch, id).changes === 1,
      );
    },
    // Разрешено только после доказанного отказа самой первой попытки.
    rejected(epoch: string, id: number) {
      return connection.run(
        (db) =>
          current(epoch) &&
          db
            .prepare(
              'UPDATE vk_owner_parts SET started_at=0 WHERE community=? AND peer=? AND epoch=? AND send_id=? AND received IS NULL',
            )
            .run(community, peer, epoch, id).changes === 1,
      );
    },
    confirm(epoch: string, id: number, received: number) {
      return connection.run(
        (db) =>
          current(epoch) &&
          db
            .prepare(
              `UPDATE vk_owner_parts SET received=?
      WHERE community=? AND peer=? AND epoch=? AND send_id=? AND started_at>0 AND (received IS NULL OR received=?)`,
            )
            .run(received, community, peer, epoch, id, received).changes === 1,
      );
    },
  };
}
