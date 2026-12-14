// Запускается оператором в изолированном контейнере без сети и ключей.
// Исходный и новый каталоги принадлежат одной и той же роли.
import { createHash, randomUUID } from 'node:crypto';
import {
  copyFileSync,
  lstatSync,
  readdirSync,
  mkdirSync,
  renameSync,
  existsSync,
  unlinkSync,
  createReadStream,
} from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

process.umask(0o077);
const [role, oldName] = process.argv.slice(2);
function check(ok) {
  if (!ok) throw Error('invalid_transfer');
}
async function digest(path) {
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(path)) hash.update(bytes);
  return hash.digest('hex');
}
function inspect(path) {
  const s = lstatSync(path);
  check(s.uid === process.getuid() && (s.isDirectory() || (s.isFile() && s.nlink === 1)));
  return s;
}
async function tree(src, dst, rename = (name) => name) {
  const entries = readdirSync(src);
  // При переименовании БД не допускаем два источника одного файла.
  check(new Set(entries.map(rename)).size === entries.length);
  const documents = src === '/old-documents' || src.startsWith('/old-documents/');
  for (const name of entries) {
    if (src === '/source' || src === '/old-documents') check(name !== '.stack-volume');
    const source = join(src, name),
      dest = join(dst, rename(name));
    const info = inspect(source);
    if (info.isDirectory()) {
      if (!existsSync(dest)) mkdirSync(dest, { mode: 0o700 });
      check(inspect(dest).isDirectory());
      await tree(source, dest);
    } else if (documents || (!name.endsWith('-shm') && !name.endsWith('-wal'))) {
      const tmp = join(dst, '.incoming-' + randomUUID());
      if (existsSync(dest)) {
        check(inspect(dest).isFile());
        if ((await digest(source)) === (await digest(dest))) continue;
      }
      try {
        copyFileSync(source, tmp);
        check((await digest(source)) === (await digest(tmp)));
        renameSync(tmp, dest);
      } finally {
        if (existsSync(tmp)) unlinkSync(tmp);
      }
    } else if (name.endsWith('-wal')) check(info.size === 0);
  }
}
function sqlite(path, expected) {
  check(inspect(path).isFile());
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    check(db.prepare('PRAGMA integrity_check(1)').get().integrity_check === 'ok');
    check(db.prepare('PRAGMA foreign_key_check').all().length === 0);
    check(db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(expected));
    if (expected === 'sessions')
      check(db.prepare('PRAGMA application_id').get().application_id === 0x41574231);
  } finally {
    db.close();
  }
}
async function penek() {
  const storage = new URL('./dist/storage/', import.meta.url);
  const { fileIdentity, openExisting, checkDatabase, backupLifetimeMs } = await import(
    new URL('database-backup.js', storage)
  );
  const { backupPaths, lockDatabase, inspectSnapshot, openControl } = await import(
    new URL('backup-control.js', storage)
  );
  const src = backupPaths('/source/' + oldName);
  check(inspect(src.control).isFile());
  const guard = lockDatabase(src, 'exclusive');
  try {
    const control = openControl(src);
    const state = control.state;
    try {
      check(
        state.live === fileIdentity(src.database) &&
          state.latest &&
          state.verification?.outcome === 'verified' &&
          !state.publishing &&
          !state.switchTo &&
          !state.reviewRequired &&
          state.latest.installation === state.installation &&
          Date.now() - state.latest.createdAt < backupLifetimeMs,
      );
      inspectSnapshot(src.latest, state.latest);
      const db = openExisting(src.database);
      try {
        checkDatabase(db);
      } finally {
        db.close();
      }
    } finally {
      control.close();
    }
    if (role === 'check') return;
    const dst = backupPaths('/target/main.sqlite');
    await tree('/source', '/target', (name) => (name === oldName ? 'main.sqlite' : name));
    await tree('/old-documents', '/documents');
    // Копия SQLite прошла побайтовую сверку. Только теперь связываем слепок
    // и рабочую базу с новыми файлами внутри постоянного тома.
    const fixed = {
      ...state,
      database: 'main.sqlite',
      live: fileIdentity(dst.database),
      latest: { ...state.latest, file: fileIdentity(dst.latest) },
    };
    inspectSnapshot(dst.latest, fixed.latest);
    const controlDb = new DatabaseSync(dst.control);
    try {
      check(
        controlDb.prepare('UPDATE backup_control SET state=? WHERE id=1').run(JSON.stringify(fixed))
          .changes === 1,
      );
    } finally {
      controlDb.close();
    }
    const { runBackup } = await import(new URL('./dist/app/database-backup.js', import.meta.url));
    const result = await runBackup(
      {
        databasePath: dst.database,
        messageRetentionDays: Number(process.env.MESSAGE_RETENTION_DAYS),
      },
      'verify',
    );
    check(result.ok);
  } finally {
    guard.close();
  }
}
try {
  check(/^[\w.-]+$/u.test(oldName));
  check(inspect('/source').isDirectory());
  if (role === 'penek' || role === 'check') await penek();
  else if (role === 'cabinet') {
    sqlite('/source/' + oldName, 'sessions');
    await tree('/source', '/target', (name) => (name === oldName ? 'auth.sqlite' : name));
    sqlite('/target/auth.sqlite', 'sessions');
  } else check(false);
} catch {
  console.error(role + ' — исходные данные или резервная копия не прошли проверку.');
  process.exitCode = 1;
}
