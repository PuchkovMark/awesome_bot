import Database from 'better-sqlite3';
import { expect, test } from 'vitest';
import { alice, profileFixture } from './helpers/profile-fact-fixture';
import { storageFixture } from './helpers/storage-fixture';
import { reconcileStagedPersonalData } from '../src/storage/personal-data-restore';
import { drawingLifetime } from '../src/storage/drawing-archive';
import { questionnairePictureStore } from '../src/storage/questionnaire-picture';

test('снимок не возвращает удалённый рисунок, снятую картинку и прежнее подтверждение', async () => {
  const f = await profileFixture();
  const backup = storageFixture();
  const now = Date.now();
  try {
    const scope = await f.chat();
    f.deliver(scope);
    const id = await f.message(scope, alice, '10', now - 1);
    const db = new Database(f.path);
    try {
      db.pragma('foreign_keys=ON');
      db.prepare(
        "INSERT INTO questionnaire_progress(chat_id,generation,user_id,attempt,presentation,template,state,answers) VALUES(?,?,?,'one','test','{}','active','[]')",
      ).run(scope.chatId, scope.generation, alice);
      db.prepare(
        "INSERT INTO drawing_archive(chat_id,generation,user_id,request_id,material_id,created_at,expires_at,kind,delivery,media_type,photo) VALUES(?,?,?,?,?, ?,?,'drawing','delivered','image/jpeg',x'01')",
      ).run(scope.chatId, scope.generation, alice, id, id, now, now + drawingLifetime);
      const store = questionnairePictureStore(f.storage);
      const target = { scope, user: alice } as const;
      const code = store.offer(target, { reference: '41:10' }, '10', now, now)!;
      expect(store.commit(target, code, Buffer.from('copied'), now)).toBe('saved');
      const remove = store.offer(target, { remove: true }, '11', now + 1, now + 1)!;
      await db.backup(backup.path);
      db.prepare('DELETE FROM messages WHERE id=?').run(id);
      expect(store.commit(target, remove, undefined, now + 2)).toBe('removed');
      const staged = new Database(backup.path);
      const authority = new Database(f.path, { readonly: true });
      try {
        staged.pragma('foreign_keys=ON');
        expect(staged.prepare('SELECT count(*) FROM drawing_archive').pluck().get()).toBe(1);
        for (let i = 0; i < 2; i++) reconcileStagedPersonalData(staged, authority, now + 3);
        for (const table of [
          'drawing_archive',
          'questionnaire_picture_choices',
          'questionnaire_pictures',
        ])
          expect(
            staged
              .prepare('SELECT count(*) FROM ' + table)
              .pluck()
              .get(),
          ).toBe(0);
        expect(staged.pragma('foreign_key_check')).toEqual([]);
      } finally {
        authority.close();
        staged.close();
      }
    } finally {
      db.close();
    }
  } finally {
    backup.cleanup();
    await f.close();
  }
});
