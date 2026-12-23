import { erasePrivateContext } from '../src/storage/private-contexts';
import Database from 'better-sqlite3';
import { copyFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { migrate, verifyMigrationHistory } from '../src/storage/migrate';
import { migrations } from '../src/storage/migrations/index';
import { productConditionsStore } from '../src/storage/product-conditions';
import {
  recordProductSelection,
  recordWebSources,
  readProductSelection,
} from '../src/storage/web-answer-sources';
import { searchStorage } from './helpers/search-storage';
import { scopeFor } from './helpers/connection-scope';
import { storageFixture } from './helpers/storage-fixture';

const decision = {
  kind: 'allowed',
  mode: 'new',
  markets: ['ozon', 'avito'],
  allowUsed: true,
  budget: 30000,
} as const;
async function queued(f: Awaited<ReturnType<typeof searchStorage>>, key: string) {
  const messageId = await f.append(key);
  const jobId = Number(
    f.transact(
      (db) =>
        db
          .prepare(
            "INSERT INTO queue_jobs(chat_id,generation,message_id,received_at,expires_at,state,owner) VALUES(?,?,?,100,101,'running','worker')",
          )
          .run(f.scope.chatId, f.scope.generation, messageId).lastInsertRowid,
    ),
  );
  const store = () => productConditionsStore(f.storage, f.scope, jobId, messageId, f.owner);
  return { jobId, messageId, store };
}
test('временная копия 120 восстанавливается со старым набором миграций', () => {
  const f = storageFixture();
  const old = migrations.slice(0, 120);
  const file = f.path + '.old';
  try {
    const db = new Database(f.path);
    migrate(db, old);
    db.close();
    copyFileSync(f.path, file);
    const current = new Database(f.path);
    migrate(current);
    expect(current.pragma('foreign_key_check')).toEqual([]);
    expect(current.prepare('SELECT * FROM product_conditions').all()).toEqual([]);
    current.close();
    const restored = new Database(file);
    expect(() => verifyMigrationHistory(restored, old)).not.toThrow();
    expect(
      restored.prepare("SELECT 1 FROM sqlite_schema WHERE name='product_conditions'").get(),
    ).toBeUndefined();
    restored.close();
  } finally {
    f.cleanup();
  }
});
test('начало и решение не теряются при повторном открытии, посторонний автор и соседний чат не получают доступ', async () => {
  const f = await searchStorage();
  try {
    const a = await queued(f, 'one');
    const b = await queued(f, 'two');
    expect(a.store().begin()).toEqual({ kind: 'start' });
    expect(a.store().begin()).toEqual({ kind: 'pending' });
    expect(b.store().begin()).toEqual({ kind: 'start' });
    expect(b.store().finish(decision)).toBe(true);
    expect(b.store().finish({ kind: 'unavailable' })).toBe(false);
    await f.reopen();
    expect(a.store().begin()).toEqual({ kind: 'pending' });
    expect(b.store().begin()).toEqual(decision);
    expect(
      productConditionsStore(f.storage, f.scope, b.jobId, b.messageId, 'vk:other').begin().kind,
    ).toBe('unavailable');
    expect(
      productConditionsStore(
        f.storage,
        scopeFor(f.storage, 'vk:other'),
        b.jobId,
        b.messageId,
        f.owner,
      ).begin().kind,
    ).toBe('unavailable');
    f.transact((db) =>
      db
        .prepare("UPDATE queue_jobs SET state='terminal',owner=NULL,outcome='expired' WHERE id=?")
        .run(a.jobId),
    );
    expect(a.store().finish(decision)).toBe(false);
    f.transact((db) => db.prepare('DELETE FROM messages WHERE id=?').run(b.messageId));
    expect(f.transact((db) => db.prepare('SELECT * FROM product_conditions').all())).toEqual([]);
  } finally {
    await f.close();
  }
});
test('сохранены только ограничения адресной подборки, отзыв источника запрещает повтор', async () => {
  const f = await searchStorage();
  try {
    const question = await f.append('q');
    const url = 'https://www.ozon.ru/product/999999/';
    const answer = await f.append('a', 'vk:bot', 'q', url);
    f.transact((db) => {
      recordWebSources(db, f.scope, 'a', question, [url]);
      recordProductSelection(db, f.scope, 'a', question, {
        query: 'пылесос',
        items: [{ url, title: 'Robin' }],
        conditions: decision,
      });
    });
    const job = await queued(f, 'ask');
    const previous = readProductSelection(f.storage, f.scope, job.messageId, f.owner);
    expect(previous?.kind === 'found' && previous.selection.conditions).toEqual({
      markets: ['ozon', 'avito'],
      allowUsed: true,
    });
    const stranger = await f.append('other', 'vk:bob', 'a');
    expect(readProductSelection(f.storage, f.scope, stranger, 'vk:bob', 'a')).toBeUndefined();
    expect(job.store().begin(answer)).toEqual({ kind: 'start' });
    expect(job.store().finish({ ...decision, mode: 'continue' }, answer)).toBe(true);
    f.transact((db) => db.prepare('DELETE FROM messages WHERE id=?').run(answer));
    expect(job.store().begin()).toEqual({ kind: 'unavailable' });
  } finally {
    await f.close();
  }
});

test('личные подборки и незавершённые проверки остаются в своём контексте, удаление снимает допуск', async () => {
  const f = await searchStorage();
  try {
    const url = 'https://www.ozon.ru/product/999999/';
    const branches: {
      question: number;
      answer: number;
      job: Awaited<ReturnType<typeof queued>>;
    }[] = [];
    for (const id of ['1', '2']) {
      const question = await f.append('q' + id);
      const answer = await f.append('a' + id, 'vk:bot', 'q' + id, url);
      f.transact((db) => {
        recordWebSources(db, f.scope, 'a' + id, question, [url]);
        recordProductSelection(db, f.scope, 'a' + id, question, {
          query: 'модель ' + id,
          items: [{ url, title: 'Robin' }],
          marketplace: 'ozon',
        });
      });
      const job = await queued(f, 'next' + id);
      branches.push({ question, answer, job });
    }
    const chat = f.scope.chatId,
      generation = f.scope.generation;
    f.transact((db) => {
      db.prepare(
        'INSERT INTO private_context_heads(chat_id,generation,active,highest) VALUES(?,?,2,2)',
      ).run(chat, generation);
      for (const [i, entry] of branches.entries()) {
        db.prepare(
          "INSERT INTO private_contexts(chat_id,generation,number,title,created_at) VALUES(?,?,?,'Личный',0)",
        ).run(chat, generation, i + 1);
        for (const id of [entry.question, entry.answer, entry.job.messageId])
          db.prepare('INSERT INTO private_context_messages VALUES(?,?,?,?)').run(
            id,
            chat,
            generation,
            i + 1,
          );
      }
    });
    const first = branches[0]!,
      second = branches[1]!;
    expect(first.job.store().begin().kind).toBe('unavailable');
    expect(readProductSelection(f.storage, f.scope, second.job.messageId, f.owner)).toMatchObject({
      kind: 'found',
      selection: { query: 'модель 2' },
    });
    expect(second.job.store().begin(first.answer).kind).toBe('unavailable');
    expect(second.job.store().begin(second.answer).kind).toBe('start');
    f.transact((db) =>
      db.prepare('UPDATE private_context_heads SET active=1 WHERE chat_id=?').run(chat),
    );
    expect(second.job.store().finish(decision, second.answer)).toBe(false);
    expect(first.job.store().begin(first.answer).kind).toBe('start');
    f.transact((db) => erasePrivateContext(db, { chatId: chat, generation, number: 2 }));
    expect(
      f.transact((db) => db.prepare('SELECT job_id FROM product_conditions').pluck().all()),
    ).toEqual([first.job.jobId]);
  } finally {
    await f.close();
  }
});
