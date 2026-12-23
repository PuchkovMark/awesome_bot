import Database from 'better-sqlite3';
import { expect, test } from 'vitest';
import { openStorage } from '../src/storage/index';
import { migrate, verifyMigrationHistory } from '../src/storage/migrate';
import { migrations } from '../src/storage/migrations/index';
import { lifecycleBackend } from '../src/storage/lifecycle-store';
import {
  addRestriction,
  liftRestriction,
  reserveAttempt,
  restriction,
} from '../src/storage/chat-restrictions';
import { activeMutes, muteWarning, recordWarning } from '../src/storage/mute-status';
import { scopeFor } from './helpers/connection-scope';
import { controlFixture } from './helpers/cabinet-controls';
import { storageFixture } from './helpers/storage-fixture';

const receipt = {
  messageId: 'notice',
  userId: 'vk:bot' as const,
  authorName: 'Пенёк',
  timestamp: 200,
};
test('число за мут, чужой чат, тёзки, бан, срок и новое назначение', async () => {
  const { db, storage, scope } = await controlFixture();
  try {
    const user = 'vk:52';
    const rev = addRestriction(db, scope, user, 'mute', 100, 500, null)!;
    addRestriction(db, scope, user, 'ban', 100, null, 1);
    addRestriction(db, scope, 'vk:53', 'mute', 100, null, null);
    const row = restriction(db, scope, user, 'mute', 150)!;
    for (const key of ['1', '1', '2']) reserveAttempt(db, row, key);
    expect(activeMutes(db, scope, 150)).toMatchObject([
      { user, count: 2 },
      { user: 'vk:53', count: 0 },
    ]);
    expect(activeMutes(db, scope, 150, user)).toHaveLength(1);
    expect(activeMutes(db, scope, 500, user)).toHaveLength(0);
    recordWarning(storage, scope, receipt, 'Мут', rev);
    const other = scopeFor(storage, 'vk:2000000002');
    expect(activeMutes(db, other, 250)).toEqual([]);
    const changed = { ...scope, generation: scope.generation + 1 };
    expect(activeMutes(db, changed, 250)).toEqual([]);
    expect(muteWarning(db, changed, 'notice', 99, 250)).toBeUndefined();
    expect(muteWarning(db, other, 'notice', 99, 250)).toBeUndefined();
    expect(muteWarning(db, scope, 'notice', 99, 250)?.revision).toBe(rev);
    expect(muteWarning(db, scope, 'notice', 99, 500)).toBeUndefined();
    expect(await storage.contextMessages.reply(scope, 'notice', 99, 100)).toBeNull();
    liftRestriction(db, scope, rev, user);
    const replacement = addRestriction(db, scope, user, 'mute', 300, null, null)!;
    recordWarning(storage, scope, { ...receipt, timestamp: 350 }, 'Мут', replacement);
    expect(muteWarning(db, scope, 'notice', 99, 350)).toBeUndefined();
    expect(activeMutes(db, scope, 350, user)[0]?.count).toBe(0);
    expect(db.prepare('SELECT count(*) FROM mute_warnings').pluck().get()).toBe(0);
    recordWarning(storage, scope, { ...receipt, messageId: 'rounded' }, 'Мут', replacement);
    expect(muteWarning(db, scope, 'rounded', 99, 350)?.revision).toBe(replacement);
  } finally {
    await storage.close();
  }
});
test('128 → 129, повторное открытие, очистка и возврат к копии', async () => {
  const f = storageFixture();
  const old = new Database(f.path);
  const previous = migrations.slice(0, 128);
  try {
    old.pragma('foreign_keys=ON');
    migrate(old, previous);
    old.exec(
      "INSERT INTO chat_connections(chat_id,generation,revision,state) VALUES ('vk:2000000001',1,0,'active');INSERT INTO chats(chat_id,enabled,created_at,response_mode,timezone) VALUES('vk:2000000001',1,1,'normal','UTC'); INSERT INTO chat_restrictions(revision,chat_id,generation,user_id,kind,started_at,outcome) VALUES('r','vk:2000000001',1,'vk:7','mute',1,'confirmed'); INSERT INTO restriction_attempts VALUES('r','stamp')",
    );
    await old.backup(f.path + '.bak');
    old.close();
    for (const first of [true, false]) {
      const storage = await openStorage(f.path);
      try {
        const scope = scopeFor(storage, 'vk:2000000001');
        const db = lifecycleBackend(storage).transaction(scope, (d) => d);
        expect(activeMutes(db, scope, 250)).toMatchObject([{ user: 'vk:7', count: 1 }]);
        if (first) recordWarning(storage, scope, receipt, 'Мут', 'r');
        expect(muteWarning(db, scope, 'notice', 99, 250)?.user).toBe('vk:7');
        if (!first) {
          db.exec('DELETE FROM messages');
          expect(db.prepare('SELECT count(*) FROM mute_warnings').pluck().get()).toBe(0);
        }
        expect(db.pragma('foreign_key_check')).toEqual([]);
      } finally {
        await storage.close();
      }
    }
    const saved = new Database(f.path + '.bak', { readonly: true });
    try {
      expect(verifyMigrationHistory(saved, previous)).toBe(128);
      expect(saved.prepare('SELECT count(*) FROM restriction_attempts').pluck().get()).toBe(1);
    } finally {
      saved.close();
    }
  } finally {
    if (old.open) old.close();
    f.cleanup();
  }
});
