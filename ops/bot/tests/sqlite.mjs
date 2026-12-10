import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { copyFileSync, existsSync, mkdtempSync, statSync } from 'node:fs';
import Database from 'better-sqlite3';

// A native online backup includes committed WAL pages, even while the source is open.
const [mode, source, target] = process.argv.slice(2);
if (mode === 'snapshot') {
  const db = new Database(source, { readonly: true, fileMustExist: true });
  try {
    await db.backup(target);
  } finally {
    db.close();
  }
} else if (mode === 'quiesced-snapshot') {
  // A hot rollback journal can require recovery before SQLite allows even a read.
  // Work on the copy only, after the operator has stopped every writer.
  const files = [source, source + '-journal', source + '-wal'];
  const inventory = () =>
    files.map((path) => {
      if (!existsSync(path)) return null;
      const { dev, ino, size, mtimeNs, ctimeNs } = statSync(path, { bigint: true });
      return [dev, ino, size, mtimeNs, ctimeNs];
    });
  const before = inventory();
  const copied = join(mkdtempSync(join(dirname(target), 'recovery-')), 'main.sqlite');
  files.forEach((path, i) => {
    if (before[i]) copyFileSync(path, copied + path.slice(source.length));
  });
  assert.deepEqual(inventory(), before, 'Исходная база изменилась во время копирования');
  const recovered = new Database(copied, { fileMustExist: true });
  try {
    assert.equal(recovered.pragma('quick_check', { simple: true }), 'ok');
    await recovered.backup(target);
  } finally {
    recovered.close();
  }
} else {
  const { openStorage } = await import('./dist/storage/storage.js');
  const { migrate, verifyMigrationHistory } = await import('./dist/storage/migrate.js');
  const { migrations } = await import('./dist/storage/migrations/index.js');

  function counts(path) {
    const db = new Database(path, { readonly: true, fileMustExist: true });
    try {
      const count = (table) =>
        db
          .prepare('SELECT count(*) FROM ' + table)
          .pluck()
          .get();
      return {
        chats: count('chats'),
        participants: count('chat_participants'),
        messages: count('messages'),
      };
    } finally {
      db.close();
    }
  }

  const copied = join(source, 'snapshot.sqlite');
  const before = counts(copied);
  await (await openStorage(copied)).close();
  assert.deepEqual(counts(copied), before);
  await (await openStorage(copied)).close();
  assert.deepEqual(counts(copied), before);

  const legacy = join(source, 'old.sqlite');
  const old = new Database(legacy);
  old.pragma('foreign_keys=ON');
  migrate(old, migrations.slice(0, -1));
  old.close();
  await (await openStorage(legacy)).close();
  const current = new Database(legacy, { readonly: true });
  assert.equal(verifyMigrationHistory(current, migrations), migrations.length);
  current.close();
  console.log(JSON.stringify({ ...before, migrations: migrations.length }));
}
