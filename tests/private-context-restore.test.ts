import { join } from 'node:path';
import { expect, test } from 'vitest';
import { storageFixture } from './helpers/storage-fixture';
import { privateFixture } from './helpers/private-contexts';
import { createSnapshot, openExisting, openCandidate } from '../src/storage/database-backup';
import { reconcileRestore } from '../src/storage/backup-history';

test('старая копия не возвращает название, сообщения, сводку и доставку удалённого разговора и сохраняет независимый', async () => {
  const files = storageFixture();
  const f = await privateFixture(files.path);
  const newer = openExisting(files.path);
  const saved = join(files.directory, 'saved.sqlite'),
    candidate = join(files.directory, 'candidate.sqlite');
  try {
    const first = await f.append('Сохранить запись');
    const waiting = f.remind(first.messageId, 'Сохранить доставку');
    await f.command({ kind: 'new', title: 'Убрать название' });
    const second = await f.append('Убрать запись');
    f.remind(second.messageId, 'Убрать доставку');
    const compress = await f.command({ kind: 'compress' });
    if (compress.kind !== 'compress') throw Error();
    expect(f.store.compression(f.scope, compress)?.save('Убрать сводку')).toBe(true);
    const confirmation = await f.warning(2);
    await createSnapshot(newer, saved, 'private', f.now + 50);
    expect(await f.command({ kind: 'confirm', code: confirmation.code }, f.now + 51)).toMatchObject(
      { kind: 'deleted', opened: 3 },
    );
    await openCandidate(saved, candidate, 'private', f.now + 52);
    const staged = openExisting(candidate, false);
    try {
      expect(reconcileRestore(staged, newer, f.now + 53, 30 * 86400000).access).toBe('full');
      expect(staged.prepare('SELECT active,highest FROM private_context_heads').get()).toEqual({
        active: 3,
        highest: 3,
      });
      expect(
        staged.prepare('SELECT title FROM private_contexts ORDER BY number').pluck().all(),
      ).toEqual(['Разговор №1', 'Разговор №3']);
      expect(
        staged.prepare("SELECT text FROM messages WHERE purpose='conversation'").pluck().all(),
      ).toEqual(['Сохранить запись']);
      expect(
        staged.prepare('SELECT reminder_id,number FROM private_context_reminders').all(),
      ).toEqual([{ reminder_id: waiting.id, number: 1 }]);
      expect(staged.prepare('SELECT id FROM personal_reminders').pluck().all()).toEqual([
        waiting.id,
      ]);
      expect(staged.prepare('SELECT * FROM private_context_notes').all()).toEqual([]);
      expect(staged.prepare('SELECT * FROM private_context_confirmations').all()).toEqual([]);
      expect(staged.pragma('foreign_key_check')).toEqual([]);
    } finally {
      staged.close();
    }
  } finally {
    newer.close();
    await f.storage.close();
    files.cleanup();
  }
});

test('отсутствие достоверного выбора в рабочей БД блокирует восстановление', async () => {
  const files = storageFixture();
  const f = await privateFixture(files.path);
  const newer = openExisting(files.path);
  const saved = join(files.directory, 'saved.sqlite'),
    candidate = join(files.directory, 'candidate.sqlite');
  try {
    await f.append('Не открывать');
    await createSnapshot(newer, saved, 'private', f.now + 1);
    f.backend.transaction(f.scope, (db) => db.exec('DELETE FROM private_context_heads'));
    await openCandidate(saved, candidate, 'private', f.now + 2);
    const staged = openExisting(candidate, false);
    try {
      expect(() => reconcileRestore(staged, newer, f.now + 3, 30 * 86400000)).toThrow();
    } finally {
      staged.close();
    }
  } finally {
    newer.close();
    await f.storage.close();
    files.cleanup();
  }
});
