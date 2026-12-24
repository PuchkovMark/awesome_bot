import Database from 'better-sqlite3';
import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gatewaySchema } from './migrations';

// Явный перечень полей — не ATTACH и не дамп произвольных таблиц Пенька.
const columns = {
  vk_private_links: 'community,peer,epoch,boundary,code_hash,expires_at,stalled,route_key',
  vk_private_routes: 'community,peer,cmid,epoch,route,state,accepted_at,issued,timed_out,parts',
  vk_private_deliveries: 'community,peer,cmid,part,send_id,started_at,received',
  vk_owner_routes:
    'community,peer,cmid,epoch,version,revision,expires,step,target,candidate,reply_author,thread,question,projects,selection,original',
  vk_owner_parts:
    'community,peer,epoch,source,part,send_id,started_at,received,role,prompt,revision,thread,question,part_count,fingerprint',
};
const tables = Object.keys(columns) as (keyof typeof columns)[];
type Row = (string | number | null)[];
interface Snapshot {
  version: 1;
  community: number;
  peer: number;
  position: string | null;
  gaps: Row[];
  routes: Record<keyof typeof columns, Row[]>;
}
interface Stage {
  community: number;
  peer: number;
  digest: string;
  ready: number;
  received: number;
  verified: number;
  retired: number;
}
export type TransferMode = 'export' | 'import' | 'verify' | 'rollback' | 'release';
const maxBundle = 64 * 1024 * 1024;

function requireState(check: unknown): asserts check {
  if (!check) throw Error('gateway_transfer_refused');
}
function verifyPath(path: string, secret = false) {
  const stat = lstatSync(path);
  requireState(stat.isFile() && stat.nlink === 1);
  if (secret)
    requireState(stat.uid === process.getuid?.() && !(stat.mode & 0o077) && stat.size <= maxBundle);
}
function checksum(snapshot: Snapshot) {
  return createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
}
function writeExclusive(path: string, value: unknown) {
  const data = JSON.stringify(value);
  requireState(Buffer.byteLength(data) <= maxBundle);
  if (existsSync(path)) {
    verifyPath(path, true);
    requireState(readFileSync(path, 'utf8') === data);
    return;
  }
  const tmp = path + '.' + randomUUID();
  const fd = openSync(tmp, 'wx', 0o600);
  try {
    writeFileSync(fd, data);
    fsyncSync(fd);
    renameSync(tmp, path);
    const dir = openSync(dirname(path), 'r');
    try {
      fsyncSync(dir);
    } finally {
      closeSync(dir);
    }
  } finally {
    closeSync(fd);
    if (existsSync(tmp)) unlinkSync(tmp);
  }
}
function checkDb(db: Database.Database) {
  requireState(
    db.pragma('integrity_check', { simple: true }) === 'ok' &&
      (db.pragma('foreign_key_check') as unknown[]).length === 0,
  );
}
function snapshot(
  db: Database.Database,
  community: number,
  peer: number,
  legacy: boolean,
): Snapshot {
  let position: string | null;
  if (legacy) {
    const checkpoint = db
      .prepare("SELECT stream_id,position FROM poll_checkpoints WHERE platform='vk'")
      .get() as { stream_id: string; position: string | null } | undefined;
    requireState(checkpoint?.stream_id === String(community));
    position = checkpoint.position;
  } else {
    const stream = db
      .prepare('SELECT position FROM gateway_stream WHERE id=1 AND community=?')
      .get(community) as { position: string | null } | undefined;
    requireState(stream);
    position = stream.position;
  }
  const gaps = db
    .prepare(
      'SELECT chat_id,generation FROM ' +
        (legacy ? 'connection_poll_gaps' : 'gateway_transfer_gaps') +
        " WHERE chat_id GLOB 'vk:*' ORDER BY chat_id",
    )
    .raw()
    .all() as Row[];
  const routes = {} as Snapshot['routes'];
  for (const table of tables) {
    const fields = columns[table].replace(
      'route_key',
      'CASE WHEN route_key IS NULL THEN NULL ELSE hex(route_key) END',
    );
    const rows = db
      .prepare('SELECT ' + fields + ' FROM ' + table + ' ORDER BY ' + columns[table])
      .raw()
      .all() as Row[];
    requireState(rows.every((row) => row[0] === community && row[1] === peer));
    routes[table] = rows;
  }
  const result = { version: 1, community, peer, position, gaps, routes } as const;
  validate(result, community, peer);
  return result;
}
function validate(data: Snapshot, community: number, peer: number) {
  requireState(data.version === 1 && data.community === community && data.peer === peer);
  requireState(
    data.position === null ||
      (typeof data.position === 'string' &&
        data.position.length > 0 &&
        data.position.length <= 1024),
  );
  requireState(
    Array.isArray(data.gaps) &&
      data.gaps.every(
        ([chat, generation]) =>
          typeof chat === 'string' &&
          /^vk:[1-9]\d*$/.test(chat) &&
          Number.isSafeInteger(generation),
      ),
  );
  for (const table of tables) {
    const rows = data.routes[table];
    requireState(
      Array.isArray(rows) &&
        rows.every(
          (row) =>
            Array.isArray(row) &&
            row.length === columns[table].split(',').length &&
            row[0] === community &&
            row[1] === peer,
        ),
    );
  }
  const links = data.routes.vk_private_links;
  requireState(links.length <= 1);
  for (const link of links)
    requireState(
      link[2] === null
        ? link[7] === null
        : typeof link[7] === 'string' && /^[0-9A-F]{64}$/.test(link[7]),
    );
}
function readBundle(path: string, community: number, peer: number) {
  verifyPath(path, true);
  const { data, digest } = JSON.parse(readFileSync(path, 'utf8')) as {
    data: Snapshot;
    digest: string;
  };
  validate(data, community, peer);
  requireState(checksum(data) === digest);
  return { data, digest };
}
function legacyTransfer(
  mode: 'export' | 'release',
  file: string,
  bundle: string,
  community: number,
  peer: number,
) {
  verifyPath(file);
  const db = new Database(file, { fileMustExist: true, timeout: 0 });
  try {
    const result = db
      .transaction(() => {
        checkDb(db);
        requireState(
          db
            .prepare(
              "SELECT 1 FROM schema_migrations WHERE version=103 AND name='owner-vk-routing'",
            )
            .get(),
        );
        const data = snapshot(db, community, peer, true);
        const digest = checksum(data);
        const lease = db
          .prepare('SELECT token,expires_at FROM queue_lease WHERE singleton=1')
          .get() as { token: string | null; expires_at: number };
        const marker = 'vk-transfer:' + digest;
        if (mode === 'release') {
          verifyPath(bundle, true);
          const permit = JSON.parse(readFileSync(bundle, 'utf8'));
          requireState(
            permit.release === digest &&
              permit.community === community &&
              permit.peer === peer &&
              lease.token === marker,
          );
          db.exec('UPDATE queue_lease SET token=NULL,expires_at=0,safety_ms=0 WHERE singleton=1');
        } else {
          requireState(lease.token === marker || !lease.token || lease.expires_at <= Date.now());
          if (existsSync(bundle))
            requireState(readBundle(bundle, community, peer).digest === digest);
          // Прежний приёмник обязан получить аренду перед началом Long Poll.
          db.prepare(
            'UPDATE queue_lease SET token=?,expires_at=?,safety_ms=0 WHERE singleton=1',
          ).run(marker, Number.MAX_SAFE_INTEGER);
        }
        return { data, digest };
      })
      .immediate();
    if (mode === 'export') writeExclusive(bundle, result);
    else unlinkSync(bundle);
    return result.digest;
  } finally {
    db.close();
  }
}
function importData(db: Database.Database, data: Snapshot, digest: string) {
  db.exec(gatewaySchema);
  db.prepare('INSERT INTO gateway_stream(id,community,position,gap,ready) VALUES (1,?,?,?,0)').run(
    data.community,
    data.position,
    Number(data.position === null || data.gaps.length > 0),
  );
  db.prepare('INSERT INTO gateway_transfer(id,peer,digest) VALUES(1,?,?)').run(data.peer, digest);
  const putGap = db.prepare('INSERT INTO gateway_transfer_gaps(chat_id,generation) VALUES(?,?)');
  for (const gap of data.gaps) putGap.run(...gap);
  for (const table of tables) {
    const fields = columns[table];
    const put = db.prepare(
      'INSERT INTO ' +
        table +
        '(' +
        fields +
        ') VALUES(' +
        fields
          .split(',')
          .map(() => '?')
          .join(',') +
        ')',
    );
    for (const row of data.routes[table]) {
      const values: (Row[number] | Buffer)[] = [...row];
      if (table === 'vk_private_links' && typeof row[7] === 'string')
        values[7] = Buffer.from(row[7], 'hex');
      put.run(...values);
    }
  }
}
function state(db: Database.Database, community: number, peer: number) {
  const stage = db
    .prepare('SELECT * FROM gateway_stream JOIN gateway_transfer USING(id) WHERE id=1')
    .get() as Stage | undefined;
  requireState(stage?.community === community && stage.peer === peer);
  return stage;
}
function gatewayTransfer(
  mode: 'import' | 'verify' | 'rollback',
  file: string,
  bundle: string,
  community: number,
  peer: number,
) {
  const lock = file + '.lock';
  if (existsSync(lock)) verifyPath(lock);
  const guard = new Database(lock, { timeout: 0 });
  let db: Database.Database | undefined;
  try {
    guard.exec('BEGIN EXCLUSIVE');
    guard.prepare('SELECT count(*) FROM sqlite_schema').get();
    if (existsSync(file)) verifyPath(file);
    if (!existsSync(file)) {
      requireState(mode === 'import');
      closeSync(openSync(file, 'wx', 0o600));
    }
    const packet =
      mode === 'import' || (mode === 'verify' && existsSync(bundle))
        ? readBundle(bundle, community, peer)
        : undefined;
    db = new Database(file, { fileMustExist: true, timeout: 0 });
    db.pragma('foreign_keys=ON');
    db.pragma('synchronous=FULL');
    const storage = db;
    const prior = db
      .transaction(() => {
        const empty = !storage.prepare("SELECT 1 FROM sqlite_schema WHERE type='table'").get();
        if (empty) {
          requireState(mode === 'import' && packet);
          importData(storage, packet.data, packet.digest);
        }
        const stage = state(storage, community, peer);
        requireState(!stage.received);
        if (stage.retired) requireState(mode === 'rollback');
        // Между фиксацией готовности и открытием ролей оператор мог
        // остановиться. Уже открытый шлюз не принимает другой пакет.
        if (mode === 'import') requireState(!stage.ready && !stage.verified);
        if (mode === 'verify' && stage.ready) requireState(stage.verified && !packet);
        checkDb(storage);
        const current = snapshot(storage, community, peer, false);
        requireState(checksum(current) === stage.digest);
        if (packet) requireState(packet.digest === stage.digest);
        if (mode === 'verify') {
          requireState(packet || stage.verified);
          if (!stage.verified) storage.exec('UPDATE gateway_transfer SET verified=1');
        }
        if (mode === 'rollback') {
          storage.exec('UPDATE gateway_stream SET ready=0; UPDATE gateway_transfer SET retired=1');
        }
        return stage;
      })
      .immediate();
    if (mode === 'verify') {
      // После обрыва между удалением и включением достаточно заново сверить
      // содержимое с уже проверенной контрольной суммой.
      if (packet) unlinkSync(bundle);
      const parent = openSync(dirname(bundle), 'r');
      try {
        fsyncSync(parent);
      } finally {
        closeSync(parent);
      }
      if (!prior.ready)
        requireState(
          db
            .prepare('UPDATE gateway_stream SET ready=1 WHERE id=1 AND received=0 AND ready=0')
            .run().changes === 1,
        );
    }
    if (mode === 'rollback') {
      if (existsSync(bundle)) {
        try {
          requireState(readBundle(bundle, community, peer).digest === prior.digest);
          unlinkSync(bundle);
        } catch {
          verifyPath(bundle, true);
          requireState(JSON.parse(readFileSync(bundle, 'utf8')).release === prior.digest);
        }
      }
      writeExclusive(bundle, { release: prior.digest, community, peer });
    }
    return prior.digest;
  } finally {
    db?.close();
    guard.close();
  }
}

export function transfer(
  mode: TransferMode,
  file: string,
  bundle: string,
  community: number,
  peer: number,
) {
  requireState(
    Number.isSafeInteger(community) &&
      community > 0 &&
      Number.isSafeInteger(peer) &&
      peer > 0 &&
      peer < 2_000_000_000,
  );
  requireState(resolve(file) !== resolve(bundle) && resolve(file + '.lock') !== resolve(bundle));
  const directory = lstatSync(dirname(bundle));
  requireState(
    directory.isDirectory() && directory.uid === process.getuid?.() && !(directory.mode & 0o077),
  );
  if (mode === 'export' || mode === 'release')
    return legacyTransfer(mode, file, bundle, community, peer);
  requireState(mode === 'import' || mode === 'verify' || mode === 'rollback');
  return gatewayTransfer(mode, file, bundle, community, peer);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , mode, file, bundle, community, peer] = process.argv;
  try {
    requireState(mode && file && bundle && community && peer && process.argv.length === 7);
    transfer(mode as TransferMode, file, bundle, Number(community), Number(peer));
    process.stdout.write('Этап переноса VK завершён.\n');
  } catch {
    process.stderr.write(
      'Перенос VK остановлен. Проверьте состояние приёмника, комплект и права каталога.\n',
    );
    process.exitCode = 1;
  }
}
