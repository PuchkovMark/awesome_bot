import { chmodSync, closeSync, lstatSync, mkdirSync, openSync, realpathSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { UserId } from '../../src/contracts/identifiers';
import { openConnection } from '../../src/storage/connection';

export type WebSessionKind = 'browser' | 'mini';
export interface WebSession {
  hash: string;
  userId: UserId;
  kind: WebSessionKind;
  expiresAt: number;
}

export async function openWebAuthStore(path: string, clock = Date.now) {
  const parent = dirname(path);
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  if (realpathSync(parent) !== resolve(parent)) throw new Error('invalid_auth_path');
  try {
    closeSync(openSync(path, 'wx', 0o600));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || !lstatSync(path).isFile())
      throw error;
  }
  const applicationId = 0x41574231;
  const connection = await openConnection(path, (db) => {
    db.transaction(() => {
      const id = db.pragma('application_id', { simple: true });
      if (id === applicationId && db.pragma('user_version', { simple: true }) === 1) return;
      if (
        id !== 0 ||
        db.pragma('user_version', { simple: true }) !== 0 ||
        db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get()
      )
        throw new Error('foreign_database');
      db.exec(`
        CREATE TABLE sessions(hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, kind TEXT NOT NULL, expires_at INTEGER NOT NULL);
        CREATE TABLE attempts(state TEXT PRIMARY KEY, browser TEXT NOT NULL, verifier TEXT NOT NULL, expires_at INTEGER NOT NULL);
        CREATE TABLE launches(proof TEXT PRIMARY KEY, expires_at INTEGER NOT NULL);
        CREATE INDEX session_expiry ON sessions(expires_at);
        CREATE INDEX attempt_expiry ON attempts(expires_at);
        CREATE INDEX launch_expiry ON launches(expires_at);
        PRAGMA application_id = ${applicationId};
        PRAGMA user_version = 1;
      `);
    }).immediate();
  });
  try {
    chmodSync(path, 0o600);
    const store = connection.run((db) => {
      const purge = db.transaction((now: number) => {
        db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now);
        db.prepare('DELETE FROM attempts WHERE expires_at <= ?').run(now);
        db.prepare('DELETE FROM launches WHERE expires_at <= ?').run(now);
      });
      const insert = db.prepare('INSERT INTO sessions VALUES (@hash, @userId, @kind, @expiresAt)');
      const take = db.prepare(
        'DELETE FROM attempts WHERE state = ? AND browser = ? AND expires_at > ?',
      );
      const finishBrowser = db.transaction(
        (state: string, browser: string, session?: WebSession) => {
          if (take.run(state, browser, clock()).changes !== 1) return false;
          if (session) insert.run(session);
          return true;
        },
      );
      const finishMini = db.transaction((proof: string, expiresAt: number, session: WebSession) => {
        if (expiresAt <= clock()) return false;
        if (
          !db
            .prepare('INSERT INTO launches VALUES (?, ?) ON CONFLICT DO NOTHING')
            .run(proof, expiresAt).changes
        )
          return false;
        insert.run(session);
        return true;
      });
      const endBrowser = db.transaction(
        (sessionHash: string | null, bindingHash: string | null) => {
          db.prepare("DELETE FROM sessions WHERE kind='browser' AND hash=?").run(sessionHash);
          db.prepare('DELETE FROM attempts WHERE browser=?').run(bindingHash);
        },
      );
      return {
        begin(state: string, browser: string, verifier: string, expiresAt: number) {
          db.prepare('INSERT INTO attempts VALUES (?, ?, ?, ?)').run(
            state,
            browser,
            verifier,
            expiresAt,
          );
        },
        verifier(state: string, browser: string) {
          return db
            .prepare('SELECT verifier FROM attempts WHERE state=? AND browser=? AND expires_at>?')
            .pluck()
            .get(state, browser, clock()) as string | undefined;
        },
        finishBrowser: finishBrowser.immediate,
        finishMini: finishMini.immediate,
        endBrowser: endBrowser.immediate,
        owner(hash: string, kind: WebSessionKind) {
          return db
            .prepare('SELECT user_id FROM sessions WHERE hash=? AND kind=? AND expires_at>?')
            .pluck()
            .get(hash, kind, clock()) as UserId | undefined;
        },
        revoke(hash: string, kind: WebSessionKind) {
          db.prepare('DELETE FROM sessions WHERE hash=? AND kind=?').run(hash, kind);
        },
        cleanup() {
          purge.immediate(clock());
        },
      };
    });
    store.cleanup();
    const timer = setInterval(() => {
      try {
        store.cleanup();
      } catch {
        /* Срок также проверяется при каждом чтении. */
      }
    }, 300_000).unref();
    return {
      ...store,
      close() {
        clearInterval(timer);
        connection.close();
      },
    };
  } catch (error) {
    connection.close();
    throw error;
  }
}
export type WebAuthStore = Awaited<ReturnType<typeof openWebAuthStore>>;
