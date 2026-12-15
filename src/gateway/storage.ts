import Database from 'better-sqlite3';
import { lstatSync, existsSync } from 'node:fs';
import type { PollCheckpoint } from '../contracts/lifecycle';
import { gatewayActionsSql, gatewaySchema } from './migrations';

function verifyPath(file: string) {
  if (!existsSync(file)) return;
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.nlink !== 1) throw Error('gateway_unsafe_database');
}

export function openGatewayStore(path: string, community: number) {
  if (!Number.isSafeInteger(community) || community <= 0 || path === ':memory:')
    throw Error('gateway_configuration');
  const lock = path + '.lock';
  verifyPath(path);
  verifyPath(lock);
  const existing = existsSync(path);
  if (!existing && existsSync(lock)) throw Error('gateway_missing_database');
  const guard = new Database(lock, { timeout: 0 });
  let connection: Database.Database | undefined;
  try {
    guard.exec('BEGIN EXCLUSIVE');
    guard.prepare('SELECT count(*) FROM sqlite_schema').get();
    const db = new Database(path, { timeout: 1500 });
    connection = db;
    db.pragma('foreign_keys=ON');
    db.pragma('journal_mode=WAL');
    db.pragma('synchronous=FULL');
    if (!existing) {
      db.transaction(() => {
        db.exec(gatewaySchema);
        db.prepare('INSERT INTO gateway_stream(id,community) VALUES (1,?)').run(community);
      })();
    }
    const version = db.pragma('user_version', { simple: true });
    if (
      (version !== 1 && version !== 2) ||
      !db
        .prepare('SELECT 1 FROM gateway_stream WHERE id=1 AND community=? AND ready=1')
        .get(community)
    )
      throw Error('gateway_wrong_installation');
    if (version === 1) db.transaction(() => db.exec(gatewayActionsSql)).immediate();
    const cursor = db.prepare('SELECT position FROM gateway_stream WHERE id=1').pluck();
    const save = db.prepare('UPDATE gateway_stream SET position=? WHERE id=1');
    const checkpoint: PollCheckpoint = {
      get position() {
        return cursor.get() as string | null;
      },
      acceptPage(position) {
        save.run(position);
      },
      recordGap(position) {
        db.transaction(() => {
          db.prepare('UPDATE gateway_stream SET position=?,gap=gap+1 WHERE id=1').run(
            position ?? null,
          );
          db.exec('UPDATE gateway_chats SET verified=0');
        })();
      },
    };
    return {
      db,
      checkpoint,
      close() {
        try {
          db.close();
        } finally {
          guard.close();
        }
      },
    };
  } catch (error) {
    connection?.close();
    guard.close();
    throw error;
  }
}
export type GatewayStore = ReturnType<typeof openGatewayStore>;
