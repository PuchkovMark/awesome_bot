import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { expect, test } from 'vitest';
import { openWebAuthStore } from '../backend/src/web-auth-store';
import { digest, issueSession, sessionLifetime } from '../backend/src/session';

test('сессии, погашение попыток и отзыв сохраняются атомарно после перезапуска', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'web-sessions-'));
  const path = join(dir, 'auth.sqlite');
  let now = 10_000;
  let store = await openWebAuthStore(path, () => now);
  try {
    const owner = issueSession('vk:17', 'browser', now);
    store.begin('a', 'browser', 'verifier', now + 500);
    expect(store.verifier('a', 'other')).toBeUndefined();
    expect(store.finishBrowser('a', 'browser', owner.record)).toBe(true);
    expect(store.finishBrowser('a', 'browser', owner.record)).toBe(false);
    store.begin('b', 'browser', 'second', now + 500);
    expect(() => store.finishBrowser('b', 'browser', owner.record)).toThrow();
    expect(store.verifier('b', 'browser')).toBe('second');
    store.close();
    store = await openWebAuthStore(path, () => now);
    expect(store.owner(digest(owner.token), 'mini')).toBeUndefined();
    expect(store.owner(digest(owner.token), 'browser')).toBe('vk:17');
    const mini = issueSession('vk:17', 'mini', now);
    expect(store.finishMini('signed', now + 500, mini.record)).toBe(true);
    expect(store.finishMini('signed', now + 500, mini.record)).toBe(false);
    store.revoke(owner.record.hash, 'browser');
    store.close();
    store = await openWebAuthStore(path, () => now);
    expect(store.owner(owner.record.hash, 'browser')).toBeUndefined();
    now += sessionLifetime;
    expect(store.owner(mini.record.hash, 'mini')).toBeUndefined();
    expect(store.verifier('b', 'browser')).toBeUndefined();
    store.cleanup();
    const check = new Database(path, { readonly: true });
    try {
      expect(check.prepare('SELECT COUNT(*) FROM sessions').pluck().get()).toBe(0);
    } finally {
      check.close();
    }
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('служебный файл не добавляет таблицы в существующую базу бота', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'web-foreign-'));
  try {
    const path = join(dir, 'bot.sqlite');
    const db = new Database(path);
    try {
      db.exec('CREATE TABLE chats(id INTEGER PRIMARY KEY); INSERT INTO chats VALUES(7)');
      await expect(openWebAuthStore(path)).rejects.toThrow();
      expect(db.prepare('SELECT id FROM chats').pluck().get()).toBe(7);
      expect(db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").pluck().all()).toEqual(
        ['chats'],
      );
    } finally {
      db.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
