import { expect, test } from 'vitest';
import { lifecycleBackend } from '../src/storage/lifecycle-store';
import { queueConfig } from '../src/core/chat-queue/validation';
import { drawingArchiveDisclosure } from '../src/core/chat-onboarding/introduction-text';
import { openStorage } from '../src/storage/index';
import { imageGenerationStore } from '../src/storage/image-generation-store';
import { queueBackend } from '../src/storage/queue-registry';
import { queueMessage } from './helpers/chat-queue';
import { scopeFor } from './helpers/connection-scope';
import { storageFixture } from './helpers/storage-fixture';
import {
  confirmDrawing,
  storeDrawing,
  visibleDrawings,
  drawingLifetime,
} from '../src/storage/drawing-archive';

test('срок от создания, снимок, частный отказ, поздняя доставка и повтор в одной личке', async () => {
  const files = storageFixture();
  const storage = await openStorage(files.path);
  const backend = queueBackend(storage);
  const user = 'vk:734';
  const scope = scopeFor(storage, user);
  const token = 'drawings';
  const photo = {
    mediaType: 'image/png',
    base64:
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aNcQAAAAASUVORK5CYII=',
  } as const;
  try {
    await storage.chats.create(scope, { enabled: true, responseMode: 'normal', createdAt: 0 });
    const db = lifecycleBackend(storage).transaction(scope, (database) => database);
    backend.acquire(token, 30000, 1000);
    const timestamp = Date.now();
    const admission = backend.admitRouted(
      token,
      scope,
      { ...queueMessage(user, '1'), userId: user, senderBot: false, isGroupChat: false, timestamp },
      () => ({
        reason: 'direct_message',
        route: { kind: 'direct_message', mode: 'normal', isGroupChat: false },
      }),
      queueConfig({}),
    ).admission;
    expect(admission.status).toBe('queued');
    const work = backend.take(token)!;
    const store = imageGenerationStore(storage, scope, work.id);
    expect(store.reserve([0], work.messageId, true).kind).toBe('ready');
    expect(store.attempt(0)).toBe(true);
    store.remember(0, photo);
    const now = timestamp + 1;
    const read = (at: number, privateOnly = false) =>
      visibleDrawings(db, scope, { actor: user, from: timestamp, through: at, privateOnly }, at);
    expect(store.archive(photo, false, now)).toBe(false);
    expect(read(now)).toBeUndefined();
    db.prepare(
      "INSERT INTO disclosure_versions(version,required_version,provider,data_policy,storage_policy,details_text,details_url,owner_contact,created_at) VALUES(1,1,'test','test','test',?,'https://example.org/','test',1)",
    ).run(drawingArchiveDisclosure);
    db.prepare(
      "INSERT INTO disclosure_publications(chat_id,generation,kind,version,state,slot,delivered_at,text,receipt) VALUES(?,?,'introduction',1,'delivered',0,1,?,'1')",
    ).run(user, scope.generation, drawingArchiveDisclosure);
    expect(storeDrawing(db, scope, work.id, photo, false, now, () => false)).toBe(false);
    expect(store.slot(0).kind).toBe('ready');
    expect(storeDrawing(db, scope, work.id, photo, false, now)).toBe(true);
    expect(store.archive(photo, false, now + 100)).toBe(true);
    expect(read(now)?.rows).toHaveLength(0);
    expect(read(now, true)?.rows).toMatchObject([
      { delivery: 'unknown', created: now, author: user },
    ]);
    store.failedDelivery();
    expect(read(now, true)?.rows).toMatchObject([{ delivery: 'failed' }]);
    db.prepare(
      "INSERT INTO messages(chat_id,platform_message_id,user_id,author_name,role,text,timestamp,sender_bot,attachment_count) VALUES(?,'2','vk:-42','Пенёк','assistant','',?,1,1)",
    ).run(user, now);
    for (let i = 0; i < 2; i++)
      db.transaction(() => confirmDrawing(db, scope, work.messageId, '2', now))();
    store.clear();
    backend.finish(token, work, 'completed');
    expect(read(now, true)?.rows).toHaveLength(0);
    expect(read(now)?.rows).toMatchObject([{ delivery: 'delivered', created: now, author: user }]);
    expect(read(now + drawingLifetime - 1)?.rows).toHaveLength(1);
    expect(read(now + drawingLifetime)?.rows).toHaveLength(0);
    db.prepare("DELETE FROM messages WHERE chat_id=? AND platform_message_id='2'").run(user);
    expect(read(now)?.rows).toHaveLength(0);
  } finally {
    await storage.close();
    files.cleanup();
  }
});
