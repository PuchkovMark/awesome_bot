import { expect, test } from 'vitest';
import { fixture, chat } from './helpers/application-response-fixture';
import { parseServiceRequest, type ServiceHandler } from '../src/contracts/bot-service';
import { ownerCommandsStore } from '../src/storage/owner-command-store';
import { claimControlMessage } from '../src/storage/chat-control-store';
import { storageFixture } from './helpers/storage-fixture';
import { migrate } from '../src/storage/migrate';
import { migrations } from '../src/storage/migrations/index';
import { openStorage } from '../src/storage/index';
import Driver from 'better-sqlite3';

test('повтор и конфликт ключа меняющей команды в текущем поколении', async () => {
  let call: ServiceHandler = () => ({ ok: false, error: 'unavailable' });
  const app = await fixture({
    bindService(fn) {
      call = fn;
      return () => {};
    },
  });
  try {
    const req = {
      operation: 'set_chat_mode',
      chatId: chat,
      generation: app.scope.generation,
      requestId: 'mode-1',
      mode: 'active',
    } as const;
    const [first, second] = await Promise.all([call(req), call(req)]);
    expect(first).toMatchObject({ ok: true });
    expect(second).toEqual(first);
    expect(await call({ ...req, mode: 'silent' })).toMatchObject({ error: 'invalid_request' });
    expect(
      await call({ ...req, requestId: 'outdated', generation: req.generation + 500 }),
    ).toMatchObject({ error: 'stale_request' });
    expect(parseServiceRequest({ ...req, ownerId: 'vk:45' })).toBeUndefined();
    const row = ownerCommandsStore(app.storage).get('vk:73', 'mode-1')!;
    expect(row.state).toBe('done');
    expect(
      claimControlMessage(app.db, chat, 'vk:73', {
        sourceChatId: 'vk:73',
        messageId: row.id,
        timestamp: Date.now(),
      }),
    ).toBe(true);
    expect(await call(req)).toEqual(first);
  } finally {
    await app.close();
  }
});

test('миграция 085 и повторная загрузка сохраняют запросы обоих каналов', async () => {
  const files = storageFixture();
  try {
    const db = new Driver(files.path);
    db.pragma('foreign_keys=ON');
    migrate(
      db,
      migrations.filter((item) => item.version <= 85),
    );
    db.exec(
      "INSERT INTO paused_reset_requests(code,owner_id,event_id,chat_id,generation,revision,send_id,state) VALUES('abcdef','vk:73',1,'vk:2',1,0,1,'pending')",
    );
    migrate(db);
    expect(db.prepare('SELECT state FROM paused_reset_requests').pluck().get()).toBe('pending');
    db.close();
    const fresh = storageFixture();
    try {
      const req = {
        operation: 'set_chat_enabled',
        chatId: 'vk:73',
        generation: 1,
        enabled: true,
        requestId: '1',
      } as const;
      const a = await openStorage(fresh.path);
      const store = ownerCommandsStore(a);
      const row = store.claim('vk:73', req)!;
      store.atomic(() => store.finish(row, { ok: true, value: { text: 'Готово' } }));
      await a.close();
      const b = await openStorage(fresh.path);
      try {
        expect(ownerCommandsStore(b).claim('vk:73', req)?.state).toBe('done');
      } finally {
        await b.close();
      }
    } finally {
      fresh.cleanup();
    }
  } finally {
    files.cleanup();
  }
});
