import Database from 'better-sqlite3';
import { expect, test } from 'vitest';
import { lifecycleBackend } from '../src/storage/lifecycle-store';
import { migrate } from '../src/storage/migrate';
import { migrations } from '../src/storage/migrations/index';
import {
  readQuestionnaireChange,
  recordQuestionnaireChange,
} from '../src/storage/questionnaire-operations';
import { alice, twin, neighbor, profileFixture } from './helpers/profile-fact-fixture';
import { scopeFor } from './helpers/connection-scope';
import { storageFixture } from './helpers/storage-fixture';

test('одна квитанция на исходник в своей беседе, откат, перезапуск и удаление', async () => {
  const f = await profileFixture();
  try {
    const scope = await f.chat();
    const second = await f.chat(neighbor);
    const source = await f.message(scope, alice, '10', 100);
    const request = await f.message(scope, twin, '12', 120);
    const other = await f.message(second, twin, '12', 120);
    const change = { source, request, action: 'save' as const, recorded: 16, partial: false };
    const write = () =>
      lifecycleBackend(f.storage).transaction(scope, (db) =>
        recordQuestionnaireChange(db, scope, change),
      );
    expect(() =>
      lifecycleBackend(f.storage).transaction(scope, (db) => {
        recordQuestionnaireChange(db, scope, change);
        throw new Error('прервано');
      }),
    ).toThrow();
    expect(() =>
      lifecycleBackend(f.storage).transaction(scope, (db) =>
        recordQuestionnaireChange(db, scope, { ...change, request: other }),
      ),
    ).toThrow();
    write();
    expect(write).toThrow();
    await f.reopen();
    const current = scopeFor(f.storage, scope.chatId);
    lifecycleBackend(f.storage).transaction(current, (db) => {
      expect(readQuestionnaireChange(db, current, source, 'save')).toMatchObject({
        recorded: 16,
        request,
      });
      expect(readQuestionnaireChange(db, second, source, 'save')).toBeUndefined();
      const access = db
        .prepare(
          'EXPLAIN QUERY PLAN SELECT recorded FROM questionnaire_operations WHERE generation=? AND source=? AND action=?',
        )
        .all(scope.generation, source, 'save');
      expect(access).toContainEqual(
        expect.objectContaining({ detail: expect.stringContaining('SEARCH') }),
      );
      db.prepare('DELETE FROM messages WHERE id=?').run(source);
      expect(readQuestionnaireChange(db, current, source, 'save')).toBeUndefined();
      expect(db.pragma('foreign_key_check')).toEqual([]);
    });
  } finally {
    await f.close();
  }
});

test('при ошибке после обновления сохраняются прежний журнал и история миграций', () => {
  const files = storageFixture();
  let db = new Database(files.path);
  try {
    db.pragma('foreign_keys=ON');
    const before = migrations.filter((m) => m.version < 155);
    migrate(db, before);
    db.exec(
      "INSERT INTO messages(chat_id,platform_message_id,user_id,author_name,role,text,timestamp) VALUES('vk:2000000001','12','vk:2','','user','Старый ответ',10)",
    );
    expect(() =>
      migrate(db, [
        ...migrations,
        { version: migrations.length + 1, name: 'fault', sql: 'SELECT * FROM missing_in_test' },
      ]),
    ).toThrow();
    expect(db.prepare('SELECT count(*) FROM schema_migrations').pluck().get()).toBe(before.length);
    expect(
      db.prepare("SELECT name FROM sqlite_schema WHERE name='questionnaire_operations'").get(),
    ).toBeUndefined();
    migrate(db);
    db.close();
    db = new Database(files.path);
    db.pragma('foreign_keys=ON');
    migrate(db);
    expect(db.prepare('SELECT text FROM messages').pluck().get()).toBe('Старый ответ');
    expect(db.pragma('integrity_check', { simple: true })).toBe('ok');
    expect(db.pragma('foreign_key_check')).toEqual([]);
  } finally {
    db.close();
    files.cleanup();
  }
});
