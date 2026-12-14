import Database from 'better-sqlite3';
import {
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import type { ChatId } from '../src/contracts';
import { documentWorkspace } from '../src/documents/workspace';
import { openStorage } from '../src/storage';
import { documentRequestStore } from '../src/storage/document-request-store';
import { attachDocumentWorkspace } from '../src/storage/document-workspace';
import { lifecycleBackend } from '../src/storage/lifecycle-store';
import { migrate } from '../src/storage/migrate';
import { storageFixture } from './helpers/storage-fixture';

const job = { chatId: 'vk:1', generation: 1, jobId: 1, sourceId: 1, fingerprint: 'same' };

test('рабочие копии разделены по беседе, поколению, заданию и источнику', () => {
  const disk = storageFixture();
  const workspace = documentWorkspace(disk.directory);
  try {
    const jobs = [
      job,
      { ...job, chatId: 'vk:2' },
      { ...job, generation: 2 },
      { ...job, jobId: 2 },
      { ...job, sourceId: 2 },
      { ...job, fingerprint: 'edited' },
    ];
    for (const [i, item] of jobs.entries()) {
      const content = Buffer.from('файл ' + i);
      expect(workspace.copy(item, 'source', content)).toEqual(content);
    }
    expect(readdirSync(disk.directory)).toHaveLength(jobs.length);
    const bytes = Buffer.from('файл 0');
    expect(() => workspace.copy(job, '../../elsewhere' as never, bytes)).toThrow();
    workspace.reconcile([job]);
    const [name] = readdirSync(disk.directory);
    expect(readdirSync(disk.directory)).toHaveLength(1);
    expect(readFileSync(join(disk.directory, name!))).toEqual(bytes);
    expect(workspace.copy(job, 'source', bytes)).toEqual(bytes);
  } finally {
    workspace.close();
    disk.cleanup();
  }
});

test('изменение, подмена ссылкой и оборванная запись не дают выдать другие байты', () => {
  const disk = storageFixture();
  const workspace = documentWorkspace(disk.directory);
  const content = Buffer.from('свой');
  try {
    const copy = () => workspace.copy(job, 'source', content);
    copy();
    const file = join(disk.directory, readdirSync(disk.directory)[0]!);
    const other = join(disk.directory, 'other');
    writeFileSync(other, 'иной', { mode: 0o600 });
    writeFileSync(file, 'иной');
    expect(copy).toThrow();
    unlinkSync(file);
    symlinkSync(other, file);
    expect(copy).toThrow();
    workspace.reconcile([job]);
    linkSync(other, file);
    expect(copy).toThrow();
    workspace.reconcile([job]);
    expect(copy()).toEqual(content);
    renameSync(file, file.replace(/\.source$/u, '.part-00000000-0000-0000-0000-000000000000'));
    workspace.reconcile([job]);
    expect(readdirSync(disk.directory)).toEqual(['other']);
    expect(copy()).toEqual(content);
    workspace.reconcile([]);
    expect(readFileSync(other, 'utf8')).toBe('иной');
  } finally {
    workspace.close();
    disk.cleanup();
  }
});

async function fixture() {
  const disk = storageFixture();
  const directory = join(disk.directory, 'files');
  mkdirSync(directory, { mode: 0o700 });
  const seed = new Database(disk.path);
  try {
    seed.pragma('foreign_keys=ON');
    migrate(seed);
    seed.exec(`
      INSERT INTO chat_connections(chat_id,generation,revision,state)
        VALUES ('vk:1',1,0,'active'),('vk:2',2,0,'active');
      INSERT INTO messages(id,chat_id,platform_message_id,user_id,author_name,role,text,timestamp)
        VALUES (1,'vk:1','1','vk:1','Имя','user','Файл',${Date.now()});
      INSERT INTO queue_jobs(id,chat_id,generation,message_id,received_at,expires_at,state,owner)
        VALUES (1,'vk:1',1,1,${Date.now()},${Date.now() + 60_000},'running','test');`);
  } finally {
    seed.close();
  }
  async function open() {
    const storage = await openStorage(disk.path);
    const lifecycle = lifecycleBackend(storage);
    const scope = lifecycle.restore({ chatId: 'vk:1' as ChatId, generation: 1 });
    const other = lifecycle.restore({ chatId: 'vk:2' as ChatId, generation: 2 });
    const close = attachDocumentWorkspace(storage, directory);
    return {
      lifecycle,
      scope,
      progress: documentRequestStore(storage, scope, 1),
      other: documentRequestStore(storage, other, 1),
      async close() {
        close();
        await storage.close();
      },
    };
  }
  return { disk, directory, open, files: () => readdirSync(directory) };
}

const file = { name: '../../other.txt', bytes: Buffer.from('первое') };
const reply = { name: 'document.pdf' as const, bytes: Buffer.from('второе') };

test('после перезапуска результат и квитанции SQLite доступны только своей заявке до отправки', async () => {
  const f = await fixture();
  let app = await f.open();
  try {
    expect(app.progress.begin(1, 'content')).toBe(true);
    expect(app.progress.source(file)).toEqual(file);
    app.progress.result('Готово', [reply]);
    expect(f.files()).toHaveLength(2);
    expect(f.files().every((name) => name.startsWith('penek-'))).toBe(true);
    expect(() => app.other.publication()).toThrow();
    expect(() => app.other.source(file)).toThrow();
    const sent = app.progress.publication();
    sent.files[0]!.rememberUpload('doc-1_5');
    sent.part.attempted();
    await app.close();
    unlinkSync(
      join(
        f.directory,
        f.files().find((name) => name.endsWith('.result0'))!,
      ),
    );
    app = await f.open();
    const resumed = app.progress.publication();
    expect(resumed.files[0]!.file).toEqual(reply);
    expect(resumed.files[0]!.uploaded()).toBe('doc-1_5');
    expect(resumed.part.attemptedAt).toBeTypeOf('number');
    expect(resumed.part.sendId).toBe(sent.part.sendId);
    resumed.part.received('9');
    await Promise.resolve();
    expect(f.files()).toEqual([]);
    expect(app.progress.read()?.receipt).toBe('9');
    expect(() => app.progress.source(file)).toThrow();
  } finally {
    await app.close();
    f.disk.cleanup();
  }
});

test.each(['отзыв', 'истечение', 'отмена'])(
  '%s закрывает доступ и удаляет рабочие файлы',
  async (reason) => {
    const f = await fixture();
    const app = await f.open();
    try {
      expect(app.progress.begin(1, 'content')).toBe(true);
      app.progress.source(file);
      app.progress.result('Готово', [reply]);
      if (reason === 'отмена') app.progress.clear();
      else
        app.lifecycle.transaction(app.scope, (db) => {
          if (reason === 'отзыв')
            db.exec(`INSERT INTO personal_deletions(code,chat_id,generation,user_id,request_event,requested_at)
        VALUES ('test','vk:1',1,'vk:1','hide',${Date.now()});
        INSERT INTO personal_hidden_messages VALUES (1,'test',0)`);
          else
            db.prepare('UPDATE document_requests SET expires_at=? WHERE job_id=1').run(
              Date.now() - 1,
            );
        });
      expect(() => app.progress.source(file)).toThrow();
      expect(() => app.progress.publication()).toThrow();
      await Promise.resolve();
      if (reason !== 'истечение') expect(f.files()).toEqual([]);
    } finally {
      await app.close();
      try {
        if (reason === 'истечение') expect(f.files()).toEqual([]);
      } finally {
        f.disk.cleanup();
      }
    }
  },
);
