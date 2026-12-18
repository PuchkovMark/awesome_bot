import { mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { storageFixture } from './helpers/storage-fixture';
import { openStorage } from '../src/storage/index';
import { attachDocumentWorkspace, workspaceFor } from '../src/storage/document-workspace';
import { expect, test } from 'vitest';
import { privateFixture } from './helpers/private-contexts';
import { fixture, until } from './helpers/application-response-fixture';
import { documentSources } from '../src/storage/document-sources';
import { personalDataStore } from '../src/storage/personal-data-store';
import { applyConversationCommand } from '../src/storage/private-contexts';
import { acceptsHistoryInput } from '../src/storage/history-retention-store';
import { tokenBudgetStore } from '../src/storage/token-budget-store';

test('прежний список источников сохраняет зависимости без выдачи нового доступа к разговору', async () => {
  const f = await privateFixture();
  try {
    const first = await f.append('Поездка. Источник первого разговора.');
    await f.command({ kind: 'new', title: 'Второй' });
    const item = await f.append('Сверь поездку из №1.');
    const answer = await f.append('Ответ со ссылкой на первый разговор', { bot: true });
    f.backend.transaction(f.scope, (db) => {
      db.prepare('UPDATE messages SET attachment_count=0 WHERE id=?').run(item.id);
      db.prepare('INSERT INTO private_context_reads VALUES (?,?)').run(
        item.id,
        JSON.stringify([first.id]),
      );
      personalDataStore(f.storage).recordAnswerSources(db, f.scope, answer.messageId, [item.id]);
    });
    expect(f.store.current(f.scope, item.id)).toBe(true);
    expect(f.store.canRead(f.scope, item.id)).toBe(false);
    expect(f.store.read(f.scope, item.id, '№1', 'поездку')).toBeUndefined();
    const warning = await f.warning(1);
    expect(await f.command({ kind: 'confirm', code: warning.code })).toMatchObject({
      kind: 'deleted',
    });
    expect(await f.storage.contextMessages.get(f.scope, answer.id)).toBeNull();
    expect(await f.storage.contextMessages.get(f.scope, item.id)).toMatchObject({ id: item.id });
    f.backend.transaction(f.scope, (db) => {
      expect(
        db.prepare('SELECT message_id FROM private_context_reads WHERE message_id=?').get(item.id),
      ).toBeUndefined();
    });
  } finally {
    await f.storage.close();
  }
});

test('предупреждение неизменно при смене выбора. Удаление отзывает очередь, сводку, факты, файлы, ответы и напоминание после допуска', async () => {
  const f = await privateFixture();
  try {
    const { storage, scope, backend, now, chatId } = f;
    const first = await f.append('Первый маркер Папоротник', { file: 'doc41_301' });
    const second = await f.append('Решение по первому вопросу');
    const r = f.remind(first.messageId, 'Только Папоротник');
    const compressed = await f.command({ kind: 'compress' });
    if (compressed.kind !== 'compress') throw Error();
    expect(f.store.compression(scope, compressed)?.save('Сводка про Папоротник')).toBe(true);
    backend.transaction(scope, (db) => {
      db.prepare(
        "INSERT INTO queue_jobs(chat_id,generation,message_id,received_at,expires_at,state) VALUES(?,?,?,?,?,'queued')",
      ).run(chatId, scope.generation, second.id, now, now + 60000);
      db.prepare(
        "INSERT INTO document_requests(job_id,source_id,fingerprint,result_text,send_id,expires_at) VALUES(1,?,'source','Данные',42,?)",
      ).run(first.id, now + 60000);
      db.prepare(
        "INSERT INTO document_request_files(job_id,ordinal,filename,bytes) VALUES(1,0,'первый.txt',x'0001')",
      ).run();
    });
    const budget = tokenBudgetStore(storage);
    budget.reserve(
      scope,
      false,
      { purpose: 'direct', input: 200, output: 400, key: 'private-test' },
      now,
    );
    const before = budget.read(scope, false, now);
    const warning = await f.warning(1);
    expect(warning).toMatchObject({ messages: 2, reminders: 1, attachments: 1 });
    expect(f.store.current(scope, first.id)).toBe(true);
    const lease = f.reminders.claimDelivery(now + 60_000, (text) => [text])!;
    const part = f.reminders.getPart(lease, now + 60_000)!;
    expect(part.text).toContain('Папоротник');
    await f.command({ kind: 'new', title: 'Оставить' });
    const own = await f.append('Независимое сообщение', { file: 'doc41_303' });
    const derivative = await f.append('Ссылка на Папоротник', { bot: true });
    backend.transaction(scope, (db) =>
      personalDataStore(storage).recordAnswerSources(db, scope, derivative.messageId, [
        own.id,
        first.id,
      ]),
    );
    const independent = f.remind(own.messageId, 'Сохранить');
    const result = await f.command({ kind: 'confirm', code: warning.code }, now + 60_001);
    expect(result).toMatchObject({ kind: 'deleted', number: 1, reminders: 1 });
    expect(f.store.number(scope)).toBe(2);
    expect(f.reminders.live(lease, now + 60_001)).toBe(false);
    expect(f.reminders.beginPart(lease, part, now + 60_001)).toBe(false);
    expect(f.reminders.list(f.recipient, now + 60_001).map((row) => row.id)).toEqual([
      independent.id,
    ]);
    expect(independent.id).not.toBe(r.id);
    expect(documentSources(storage).metadata(scope, own.id)?.refs).toEqual(['doc41_303']);
    expect(await storage.contextMessages.get(scope, derivative.id)).toBeNull();
    expect(budget.read(scope, false, now)).toEqual(before);
    backend.transaction(scope, (db) => {
      for (const table of [
        'private_context_notes',
        'queue_jobs',
        'document_requests',
        'document_request_files',
      ])
        expect(
          db
            .prepare('SELECT count(*) FROM ' + table)
            .pluck()
            .get(),
          table,
        ).toBe(0);
      expect(
        db.prepare("SELECT rowid FROM messages_fts WHERE messages_fts MATCH 'Папоротник'").all(),
      ).toEqual([]);
      expect(db.pragma('foreign_key_check')).toEqual([]);
      expect(
        acceptsHistoryInput(db, scope, {
          chatId,
          userId: chatId,
          authorName: '',
          role: 'user',
          timestamp: now,
          messageId: first.messageId,
          text: 'Старое событие',
        }),
      ).toBe(false);
    });
    expect(await f.command({ kind: 'confirm', code: warning.code })).toMatchObject({
      kind: 'notice',
    });
    expect(await f.command({ kind: 'new' })).toMatchObject({ number: 3 });
  } finally {
    await f.storage.close();
  }
});

test('код не допускает подмену пользователя, повтор, срок ровно пять минут и изменение набора сообщений или напоминаний', async () => {
  const f = await privateFixture();
  try {
    const first = await f.append('Проверка');
    const initial = await f.warning(1);
    expect(() =>
      f.backend.transaction(f.scope, (db) =>
        applyConversationCommand(
          db,
          f.scope,
          first.id,
          'vk:42',
          { kind: 'confirm', code: initial.code },
          f.now,
        ),
      ),
    ).toThrow();
    expect(await f.command({ kind: 'confirm', code: '000000000000' })).toMatchObject({
      kind: 'notice',
    });
    expect(await f.command({ kind: 'confirm', code: initial.code }, f.now + 300000)).toMatchObject({
      kind: 'notice',
    });
    const changed = await f.warning(1);
    await f.append('Важно сохранить');
    expect(await f.command({ kind: 'confirm', code: changed.code })).toMatchObject({
      kind: 'notice',
      text: expect.stringContaining('изменился'),
    });
    const reminders = await f.warning(1);
    f.remind(first.messageId, 'Не удалить');
    expect(await f.command({ kind: 'confirm', code: reminders.code })).toMatchObject({
      kind: 'notice',
      text: expect.stringContaining('изменился'),
    });
    expect(f.store.number(f.scope)).toBe(1);
    const latest = await f.warning(1);
    expect(await f.command({ kind: 'confirm', code: latest.code })).toMatchObject({
      kind: 'deleted',
      opened: 2,
    });
    expect(f.store.number(f.scope)).toBe(2);
    expect(await f.storage.contextMessages.list(f.scope, { limit: 3 })).toEqual([]);
    expect(await f.command({ kind: 'select', number: 1 })).toMatchObject({ kind: 'notice' });
  } finally {
    await f.storage.close();
  }
});

test('удаление через личку не публикует опоздавший ответ, а старая цитата после удаления не открывает разговор', async () => {
  const app = await fixture();
  const deferred = Promise.withResolvers<Awaited<ReturnType<typeof app.complete>>>();
  try {
    app.at(1000);
    const send = async (text: string, parent?: number) => {
      const n = app.sends.length;
      app.submit(text, 41, parent === undefined ? undefined : app.message(parent, 41), 41);
      await until(() => expect(app.sends.length).toBe(n + 1));
      return app.sends.at(-1)!.text;
    };
    app.complete.mockImplementationOnce(() => deferred.promise);
    const q = app.submit('Удаляемый текст', 41, undefined, 41);
    await until(() => expect(app.complete).toHaveBeenCalledOnce());
    const warning = await send('/удалить-контекст 1');
    expect(warning).toContain('Переписка в VK сохранится');
    const command = warning.split('\n').at(-1)!;
    expect(await send(command)).toContain('Открыт новый пустой разговор №2');
    deferred.resolve({ kind: 'complete', text: 'Опоздал', usage: { input: 1, output: 2 } });
    expect(await send('А этот вопрос?', q)).toContain('Не могу подтвердить');
    expect(app.complete).toHaveBeenCalledOnce();
    expect(app.sends.map((row) => row.text)).not.toContain('Опоздал');
    expect(
      app.db.prepare("SELECT count(*) FROM messages WHERE text='Удаляемый текст'").pluck().get(),
    ).toBe(0);
    expect(await send(command)).toContain('Код неверен');
  } finally {
    deferred.resolve({ kind: 'empty', usage: { input: 0, output: 0 } });
    await app.close();
  }
}, 15000);

test('после остановки обработчика файлов удалённые рабочие копии очищаются при запуске по сохранённым заданиям', async () => {
  const disk = storageFixture();
  const dir = join(disk.directory, 'files');
  mkdirSync(dir, { mode: 0o700 });
  try {
    const f = await privateFixture(disk.path);
    try {
      const first = await f.append('Файл', { file: 'doc41_403' });
      const stale = await f.warning(1);
      f.backend.transaction(f.scope, (db) => {
        db.prepare(
          "INSERT INTO queue_jobs(id,chat_id,generation,message_id,received_at,expires_at,state) VALUES(1,?,?,?,?,?,'queued')",
        ).run(f.chatId, f.scope.generation, first.id, f.now, f.now + 60_000);
        db.prepare(
          "INSERT INTO document_requests(job_id,source_id,fingerprint,result_text,send_id,expires_at) VALUES(1,?,'source','Материал',403,?)",
        ).run(first.id, f.now + 60_000);
        db.prepare(
          "INSERT INTO document_request_files(job_id,ordinal,filename,bytes) VALUES(1,0,'первый.txt',x'0001')",
        ).run();
      });
      const close = attachDocumentWorkspace(f.storage, dir);
      try {
        const job = { ...f.scope, jobId: 1, sourceId: first.id, fingerprint: 'source' };
        workspaceFor(f.storage)!.copy(job, 'source', Buffer.from('Запись'));
        workspaceFor(f.storage)!.copy(job, 'result0', Buffer.from([0, 1]));
      } finally {
        close();
      }
      expect(await f.command({ kind: 'confirm', code: stale.code })).toMatchObject({
        kind: 'notice',
        text: expect.stringContaining('изменился'),
      });
      const confirmed = await f.warning(1);
      expect(await f.command({ kind: 'confirm', code: confirmed.code })).toMatchObject({
        kind: 'deleted',
      });
      expect(readdirSync(dir)).toHaveLength(2);
    } finally {
      await f.storage.close();
    }
    const reopened = await openStorage(disk.path);
    try {
      const close = attachDocumentWorkspace(reopened, dir);
      try {
        expect(readdirSync(dir)).toEqual([]);
      } finally {
        close();
      }
    } finally {
      await reopened.close();
    }
  } finally {
    disk.cleanup();
  }
});
