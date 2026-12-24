import Database from 'better-sqlite3';
import { expect, test, vi } from 'vitest';
import { openStorage } from '../src/storage/index';
import { migrate, verifyMigrationHistory } from '../src/storage/migrate';
import { migrations } from '../src/storage/migrations/index';
import { chatSummaryStore } from '../src/storage/chat-summary-store';
import { lifecycleBackend } from '../src/storage/lifecycle-store';
import { recapWorkflows } from '../src/storage/mastra-workflows';
import { recapExecutor } from '../src/app/mastra/recap';
import { openMastra } from '../src/app/mastra/runtime';
import { recapFormat } from '../src/core/chat-summaries/context';
import { deepSeekModel } from '../src/llm/deepseek-input';
import { scopeFor } from './helpers/connection-scope';
import { storageFixture } from './helpers/storage-fixture';

const period = { from: 0, to: 100, timezone: 'UTC' };
const revision = { format: recapFormat, model: deepSeekModel };
test('новая БД, одновременные заявки, истечение владения и повторное открытие после фиксации', async () => {
  const files = storageFixture();
  let storage = await openStorage(files.path);
  const mastra = await openMastra();
  try {
    let scope = scopeFor(storage, 'vk:10');
    const message = await storage.messages.append(scope, {
      chatId: scope.chatId,
      role: 'user',
      userId: 'vk:5',
      messageId: '1',
      authorName: 'Ира',
      text: 'Я принесу ключ.',
      timestamp: 10,
      isGroupChat: true,
    });
    const ids = [message.id];
    const now = Date.now();
    let store = chatSummaryStore(storage, 'recap');
    const claim = (at: number, background = false) =>
      store.claim(scope, period, 'fragment', ids, [], at, background, undefined, revision);
    const first = claim(now - 120001, true);
    if (first?.kind !== 'owned') throw Error('claim');
    expect(claim(now - 120000)).toBeNull();
    expect(recapWorkflows(storage).owned(scope, first.id, first.token, now)).toBe(false);
    expect(store.hold(scope, first.id, first.token)).toBe(false);
    const second = claim(now);
    if (second?.kind !== 'owned') throw Error('reclaim');
    expect(store.finish(scope, first.id, first.token, 'Старая версия')).toBeNull();
    const compose = vi.fn(async () => {
      const facts = [['Ключ у Иры', message.id] as const];
      const entry = store.finish(scope, second.id, second.token, 'Ключ у Иры', facts);
      if (!entry) throw Error('finish');
      return { entry, ids, facts };
    });
    const run = recapExecutor(mastra, storage);
    const completed = await run(
      scope,
      second,
      () => store.hold(scope, second.id, second.token),
      compose,
    );
    expect(completed.entry.text).toBe('Ключ у Иры');
    await expect(run(scope, second, () => true, compose)).rejects.toThrow();
    expect(compose).toHaveBeenCalledTimes(1);
    await storage.close();
    storage = await openStorage(files.path);
    scope = scopeFor(storage, 'vk:10');
    store = chatSummaryStore(storage, 'recap');
    expect(claim(now + 300000)).toMatchObject({ kind: 'ready', entry: { id: second.id } });
    expect(recapWorkflows(storage).saved(scope, second.id, 1)).toBe(true);
    expect(chatSummaryStore(storage).entries(scope, period, 'fragment', message.id)).toEqual([]);
    lifecycleBackend(storage).transaction(scope, (db) => {
      const row = db.prepare('SELECT * FROM mastra_recap_workflows WHERE id=?').get(second.id);
      expect(row).toMatchObject({ step: 'saved', version: recapFormat, claim: null });
      expect(JSON.stringify(row)).not.toMatch(/Иры|принесу/);
      db.prepare('UPDATE messages SET text=? WHERE id=?').run('Ключ у Коли', message.id);
    });
    expect(recapWorkflows(storage).saved(scope, second.id, 1)).toBe(false);
    const third = claim(now);
    if (third?.kind !== 'owned') throw Error('new revision');
    expect(store.pending(scope, third.id, third.token, now)).toBe(true);
    store.release(scope, third.id, third.token);
    expect(claim(now + 2 * 86400000)).toEqual({ kind: 'deferred' });
  } finally {
    await mastra.shutdown();
    await storage.close();
    files.cleanup();
  }
});
test('миграции с предыдущего выпуска атомарны и не изменяют сохранённые сводки', () => {
  const files = storageFixture();
  let db = new Database(files.path);
  try {
    const index = migrations.findIndex((row) => row.name === 'mastra-workflows');
    expect(index).toBeGreaterThan(0);
    const old = migrations.slice(0, index);
    const upgrade = migrations.slice(0, index + 1);
    db.pragma('foreign_keys=ON');
    migrate(db, old);
    db.exec(`
    INSERT INTO chat_connections(chat_id,generation,revision,state) VALUES('vk:1',1,0,'active');
    INSERT INTO messages(chat_id,platform_message_id,user_id,author_name,role,text,timestamp)
     VALUES('vk:1','1','vk:2','Маша','user','Встреча в зале Б',1);
    INSERT INTO chat_summaries(chat_id,generation,level,timezone,starts_at,ends_at,fingerprint,last_id,source_count,text)
     VALUES('vk:1',1,'fragment','UTC',0,10,'existing',1,1,'Зал Б');
    INSERT INTO chat_summary_sources(summary_id,message_id) VALUES(1,1);
   `);
    expect(() =>
      migrate(db, [
        ...upgrade,
        {
          version: index + 2,
          name: 'broken',
          sql: 'DELETE FROM chat_summaries; INSERT INTO missing_table VALUES(1);',
        },
      ]),
    ).toThrow();
    expect(verifyMigrationHistory(db, old)).toBe(index);
    expect(
      db.prepare("SELECT 1 FROM sqlite_schema WHERE name='mastra_recap_workflows'").get(),
    ).toBeUndefined();
    expect(db.prepare('SELECT text FROM chat_summaries').pluck().get()).toBe('Зал Б');
    migrate(db, upgrade);
    db.close();
    db = new Database(files.path);
    db.pragma('foreign_keys=ON');
    migrate(db, upgrade);
    expect(verifyMigrationHistory(db, upgrade)).toBe(index + 1);
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
    expect(db.pragma('foreign_key_check')).toEqual([]);
    expect(db.pragma('integrity_check', { simple: true })).toBe('ok');
    expect(db.prepare('SELECT step,access FROM mastra_recap_workflows').get()).toEqual({
      step: 'saved',
      access: 'legacy',
    });
    expect(db.prepare('SELECT text FROM chat_summaries').pluck().get()).toBe('Зал Б');
  } finally {
    db.close();
    files.cleanup();
  }
});
