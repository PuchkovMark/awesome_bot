import assert from 'node:assert/strict';
import {
  readFileSync,
  statSync,
  statfsSync,
  truncateSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { openStorage } from '../../../dist/storage/storage.js';
import { lifecycleBackend } from '../../../dist/storage/lifecycle-store.js';
import { backupWorker } from '../../../dist/app/backup-worker.js';
import { runBackup } from '../../../dist/app/database-backup.js';
import Database from 'better-sqlite3';

const [action] = process.argv.slice(2);
const root = '/var/lib/penek/data';
const path = root + '/isolated.sqlite';
const latest = root + '/backups/latest.sqlite';
const config = { databasePath: path, messageRetentionDays: 30 };
const chat = 'vk:116';
const day = 86_400_000;
if (process.env.BACKUP_STAND !== 'synthetic' || process.env.DATABASE_PATH !== path)
  throw Error('Только для отдельного испытания 181');

async function seed() {
  const storage = await openStorage(path);
  try {
    const life = lifecycleBackend(storage);
    const scope = life.apply(life.begin(chat), { confidence: 'confirmed', bot: 'present' }).scope;
    await storage.chats.create(scope, {
      createdAt: Date.now(),
      enabled: true,
      responseMode: 'normal',
    });
    await storage.messages.append(scope, {
      chatId: chat,
      messageId: '1',
      userId: 'vk:42',
      authorName: '',
      role: 'user',
      text: 'проверка',
      timestamp: Date.now(),
    });
    life.transaction(scope, (db) => {
      const message = db.prepare('SELECT id FROM messages WHERE chat_id=?').pluck().get(chat);
      const id = db
        .prepare(
          `INSERT INTO queue_jobs(chat_id,generation,message_id,received_at,expires_at,state,owner)
         VALUES (?,?,?,?,?,'running','test')`,
        )
        .run(chat, scope.generation, message, Date.now(), Date.now() + day).lastInsertRowid;
      db.prepare(
        `INSERT INTO document_requests(job_id,source_id,fingerprint,send_id,expires_at,result_text)
        VALUES (?,?,'synthetic',314,?,'готово')`,
      ).run(id, message, Date.now() + day);
      db.prepare(
        `INSERT INTO document_request_files(job_id,ordinal,filename,bytes) VALUES (?,0,'document.xlsx',?)`,
      ).run(id, readFileSync('/fixture.xlsx'));
    });
  } finally {
    await storage.close();
  }
}

function check() {
  const db = new Database(latest, { readonly: true, fileMustExist: true });
  try {
    assert.equal(
      db.prepare('SELECT text FROM messages WHERE chat_id=?').pluck().get(chat),
      'проверка',
    );
    assert.equal(db.prepare('SELECT enabled FROM chats WHERE chat_id=?').pluck().get(chat), 1);
    assert.deepEqual(
      db.prepare('SELECT bytes FROM document_request_files').pluck().get(),
      readFileSync('/fixture.xlsx'),
    );
    assert.equal(db.pragma('integrity_check', { simple: true }), 'ok');
    assert.deepEqual(db.pragma('foreign_key_check'), []);
    const snapshot = readFileSync(latest);
    for (const marker of [
      'only-in-workspace-181',
      'only-in-openclaw-181',
      'only-in-cabinet-181',
      'synthetic-key-181',
    ])
      assert.equal(snapshot.includes(marker), false);
  } finally {
    db.close();
  }
}

const worker = backupWorker(config);
const run = (name) => worker(name, AbortSignal.timeout(15_000));
if (action === 'isolated') {
  await seed();
  assert.equal((await run('create')).outcome, 'created');
  check();
  assert.equal((await run('verify')).outcome, 'verified');
  console.log('Сообщение, настройка и Excel из SQLite подтверждены, посторонние данные исключены.');
} else if (action === 'faults') {
  await seed();
  const now = Date.now();
  const created = await runBackup(config, 'create', { now: () => now - 2 * day });
  assert.equal(created.ok, true);
  const inode = statSync(latest).ino;
  for (const phase of ['copied', 'before_publish']) {
    const result = await runBackup(config, 'create', {
      checkpoint(at) {
        if (at !== phase) return;
        if (at === 'copied') truncateSync(root + '/backups/.incoming.sqlite', 0);
        else throw Error('publication interrupted');
      },
    });
    assert.equal(result.ok, false);
    assert.equal(result.latestAt, created.latestAt);
    assert.equal(statSync(latest).ino, inode);
    check();
  }
  const disk = statfsSync(root);
  const free = disk.bavail * disk.bsize;
  assert.ok(free < 64 * 1024 * 1024 && free > 1024 * 1024);
  writeFileSync(root + '/padding', Buffer.alloc(free - 96 * 1024, 1));
  try {
    assert.equal((await run('create')).ok, false);
    assert.equal(statSync(latest).ino, inode);
    check();
  } finally {
    unlinkSync(root + '/padding');
  }
  const status = await runBackup(config, 'status', { now: () => now + 28 * day });
  assert.equal(status.latestAt, null);
  assert.equal(statSync(latest, { throwIfNoEntry: false }), undefined);
  console.log('Прерывание, повреждение, нехватка места и срок 30 суток проверены.');
} else if (action === 'old') {
  // На стенде дата задаётся при создании прежнего снимка, без перевода часов ОС.
  await seed();
  assert.equal(
    (await runBackup(config, 'create', { now: () => Date.now() - 3 * day })).outcome,
    'created',
  );
} else if (action === 'check') check();
else throw Error('invalid_backup_fixture');
