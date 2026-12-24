import Database from 'better-sqlite3';
import { expect, test } from 'vitest';
import { createLifecycleService } from '../src/core/index';
import { introductionStore } from '../src/storage/chat-introduction-store';
import { openStorage } from '../src/storage/index';
import { migrate } from '../src/storage/migrate';
import { migrations } from '../src/storage/migrations/index';
import { storageFixture } from './helpers/storage-fixture';

test('состояние и операция отправки переживают перезапуск на обновлённой БД', async () => {
  const fixture = storageFixture();
  const old = new Database(fixture.path);
  try {
    migrate(old, migrations.slice(0, 13));
    old.exec(
      "INSERT INTO chat_connections(chat_id,generation,revision,state) VALUES ('vk:old',1,0,'active')",
    );
    old.exec('UPDATE lifecycle_clock SET value=1');
    old.exec(
      "INSERT INTO chats(chat_id,response_mode,timezone,enabled,created_at) VALUES ('vk:old','silent','UTC',0,0)",
    );
  } finally {
    old.close();
  }
  let storage = await openStorage(fixture.path);
  const lifecycle = () =>
    createLifecycleService({
      storage,
      ownerId: 'vk:owner',
      source: {
        async observe() {
          return { confidence: 'confirmed', bot: 'present' };
        },
      },
    });
  try {
    const first = lifecycle().current('vk:old');
    const store = introductionStore(storage);
    expect(await storage.chats.get(first)).toMatchObject({
      timezone: 'UTC',
      responseMode: 'silent',
      enabled: false,
    });
    expect(store.ensure(first, 'introduction').state).toBe('existing');
    const fresh = (await lifecycle().verify('vk:fresh')).scope!;
    const intro = store.ensure(fresh, 'introduction');
    expect(store.ensure(fresh, 'introduction').id).toBe(intro.id);
    const sending = store.claim(fresh, intro.id, 'Синтетическое предупреждение', 10)!;
    expect(store.claim(fresh, intro.id, 'Повтор', 11)).toBeNull();
    await storage.close();
    storage = await openStorage(fixture.path);
    const next = lifecycle().current('vk:fresh');
    const reopened = introductionStore(storage);
    reopened.recover(next);
    expect(reopened.publications(next)).toMatchObject([
      { state: 'unknown', sendId: sending.sendId },
    ]);
    expect(reopened.claim(next, intro.id, 'Другой текст', 12)).toBeNull();
    expect(reopened.claim(next, intro.id, 'Другой текст', 15, 5)).toBeNull();
    const replay = reopened.claim(next, intro.id, 'Другой текст', 12, 5)!;
    expect(replay).toMatchObject({
      sendId: sending.sendId,
      text: sending.text,
      attempt: 2,
      replayUntil: 15,
    });
    expect(reopened.finish(next, replay, 'unknown', 13, 'unconfirmed', null)).toBe(true);
    expect(reopened.claim(next, intro.id, 'Другой текст', 14, 5)).toBeNull();
  } finally {
    await storage.close();
    fixture.cleanup();
  }
});
