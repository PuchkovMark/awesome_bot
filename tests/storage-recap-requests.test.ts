import { expect, test } from 'vitest';
import { openStorage } from '../src/storage/index';
import { lifecycleBackend } from '../src/storage/lifecycle-store';
import { recapRequestStore } from '../src/storage/recap-request-store';
import { chatSummaryStore } from '../src/storage/chat-summary-store';
import { storageFixture } from './helpers/storage-fixture';
import { scopeFor } from './helpers/connection-scope';

test('снимок периода, записи порций и квитанции переживают перезапуск и принадлежат одной беседе', async () => {
  const files = storageFixture();
  let storage = await openStorage(files.path);
  try {
    const scope = scopeFor(storage, 'vk:10');
    const root = await storage.messages.append(scope, {
      chatId: scope.chatId,
      role: 'user',
      userId: 'vk:3',
      authorName: 'Ира',
      messageId: '1',
      text: 'Перескажи',
      timestamp: 100,
    });
    const job = lifecycleBackend(storage).transaction(scope, (db) =>
      Number(
        db
          .prepare(
            "INSERT INTO queue_jobs(chat_id,generation,message_id,received_at,expires_at,state,owner) VALUES(?,?,?,100,101,'running','worker')",
          )
          .run(scope.chatId, scope.generation, root.id).lastInsertRowid,
      ),
    );
    const period = { from: 0, to: 100, timezone: 'UTC' };
    const claim = chatSummaryStore(storage).claim(scope, period, 'fragment', [root.id], [], 100);
    if (claim?.kind !== 'owned') throw Error('Ожидался фрагмент');
    let progress = recapRequestStore(storage, scope, job);
    progress.begin(root.id, period);
    progress.begin(root.id, { ...period, from: 50 });
    progress.remember(claim.id, 'batch', 'Собрано', () => true);
    const part = progress.part(0, 'Итог');
    part.attempted();
    part.received('456');
    expect(progress.confirm(0, '456')).toBe(true);
    const neighbor = recapRequestStore(storage, scopeFor(storage, 'vk:20'), job);
    expect(neighbor.read()).toBeUndefined();
    expect(neighbor.note(claim.id, 'batch')).toBeUndefined();
    expect(() => neighbor.part(0, 'Итог')).toThrow();
    neighbor.clear();
    await storage.close();
    storage = await openStorage(files.path);
    const reopened = scopeFor(storage, 'vk:10');
    progress = recapRequestStore(storage, reopened, job);
    expect(progress.read()).toEqual({ ...period, root: root.id });
    expect(progress.note(claim.id, 'batch')).toBe('Собрано');
    expect(progress.part(0, 'Итог')).toMatchObject({ sendId: part.sendId, receipt: '456' });
    expect(progress.confirm(0, '456')).toBe(false);
    expect(() => progress.part(0, 'Иной текст')).toThrow();
    lifecycleBackend(storage).transaction(reopened, (db) =>
      db.prepare('DELETE FROM messages WHERE id=?').run(root.id),
    );
    expect(progress.read()).toBeUndefined();
    expect(progress.note(claim.id, 'batch')).toBeUndefined();
  } finally {
    await storage.close();
    files.cleanup();
  }
});
