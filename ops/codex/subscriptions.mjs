import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { lstatSync, realpathSync } from 'node:fs';
import { join } from 'node:path';

export function privateDir(path) {
  const stat = lstatSync(path);
  if (!stat.isDirectory() || stat.mode & 0o077 || stat.uid !== process.getuid())
    throw Error('private_directory_required');
}
export const label = (text) =>
  typeof text === 'string' && /^[\p{L}\p{N} ._-]{1,64}$/u.test(text) && !!text.trim();
export const positive = (n) => Number.isSafeInteger(n) && n > 0;
export function registry(dir) {
  privateDir(dir);
  const db = new DatabaseSync(join(dir, 'subscriptions.sqlite'));
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=2000;
    CREATE TABLE IF NOT EXISTS projects(name TEXT PRIMARY KEY, path TEXT NOT NULL UNIQUE);
    CREATE TABLE IF NOT EXISTS threads(ref TEXT PRIMARY KEY, thread TEXT NOT NULL, project TEXT NOT NULL REFERENCES projects(name) ON DELETE CASCADE,
      epoch TEXT NOT NULL, title TEXT NOT NULL, selected INTEGER NOT NULL, UNIQUE(thread,epoch));
    CREATE TABLE IF NOT EXISTS notices(id TEXT PRIMARY KEY, ref TEXT NOT NULL REFERENCES threads(ref) ON DELETE CASCADE,
      text TEXT NOT NULL, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS receipts(id TEXT PRIMARY KEY, state TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS binding(id INTEGER PRIMARY KEY CHECK(id=1), epoch TEXT, peer INTEGER, community INTEGER);`);
  const query = (sql) => db.prepare(sql);
  const get = (ref, epoch) =>
    query('SELECT * FROM threads WHERE ref=? AND epoch=?').get(ref, epoch);
  const current = () => query('SELECT * FROM binding WHERE id=1').get();
  function bind(epoch, peer, community) {
    const prev = current();
    if (prev?.epoch === epoch && peer === prev.peer && community === prev.community) return;
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec('DELETE FROM threads; DELETE FROM notices');
      query('INSERT OR REPLACE INTO binding VALUES(1,?,?,?)').run(epoch, peer, community);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
  return {
    current,
    bind,
    get,
    addProject(name, path) {
      if (!label(name) || !lstatSync(path).isDirectory()) throw Error('invalid_project');
      query('INSERT INTO projects VALUES(?,?)').run(name, realpathSync(path));
    },
    removeProject(name) {
      query('DELETE FROM projects WHERE name=?').run(name);
    },
    projects: () => query('SELECT * FROM projects ORDER BY name').all(),
    project: (name) => query('SELECT path FROM projects WHERE name=?').get(name)?.path,
    choose(thread, project, title, epoch, selected = true) {
      if (
        !label(title) ||
        !epoch ||
        current()?.epoch !== epoch ||
        !/^[a-zA-Z0-9_-]{1,160}$/.test(thread)
      )
        throw Error('invalid_thread');
      return query(`INSERT INTO threads VALUES(?,?,?,?,?,?) ON CONFLICT(thread,epoch)
        DO UPDATE SET title=excluded.title,selected=excluded.selected WHERE project=excluded.project RETURNING *`).get(
        randomUUID(),
        thread,
        project,
        epoch,
        title,
        Number(selected),
      );
    },
    revoke(ref) {
      query('DELETE FROM threads WHERE ref=?').run(ref);
    },
    list: (epoch) => query('SELECT * FROM threads WHERE epoch=?').all(epoch),
    send(ref, text) {
      if (!text?.trim() || text.length > 32000 || !get(ref, current()?.epoch ?? '')?.selected)
        throw Error('invalid_notice');
      query('INSERT INTO notices VALUES(?,?,?,?)').run(
        randomUUID(),
        ref,
        text,
        Date.now() + 300000,
      );
    },
    notices() {
      query('DELETE FROM notices WHERE expires<=?').run(Date.now());
      return query('SELECT id,ref,text FROM notices LIMIT 20').all();
    },
    ack(id) {
      query('DELETE FROM notices WHERE id=?').run(id);
    },
    claim: (id) => query("INSERT OR IGNORE INTO receipts VALUES(?,'issued')").run(id).changes === 1,
    finish: (id) => query("UPDATE receipts SET state='done' WHERE id=?").run(id),
    close: () => db.close(),
  };
}
