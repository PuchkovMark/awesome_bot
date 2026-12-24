import { expect, test } from 'vitest';
import Database from 'better-sqlite3';
import { openStorage } from '../src/storage/index';
import { scopeFor } from './helpers/connection-scope';
import { storageFixture } from './helpers/storage-fixture';
import { queueBackend } from '../src/storage/queue-registry';
import { queueConfig } from '../src/core/chat-queue/validation';
import { queueMessage } from './helpers/chat-queue';
import { traceBackend } from '../src/storage/trace-store';

test('причина молчания относится только к видимому входу и не восстанавливается догадкой', async () => {
  const files = storageFixture();
  const storage = await openStorage(files.path);
  const db = new Database(files.path);
  try {
    const scope = scopeFor(storage, 'vk:2000000007');
    await storage.chats.create(scope, { enabled: true, responseMode: 'normal', createdAt: 0 });
    const queue = queueBackend(storage);
    const traces = traceBackend(storage);
    queue.acquire('test', 30000, 5000);
    for (const reason of ['silent', 'reply_other', 'reply_unknown', 'mention_flood'] as const) {
      const { admission } = queue.admitRouted(
        'test',
        scope,
        {
          ...queueMessage(scope.chatId, reason),
          text: 'Секретная реплика',
          isGroupChat: true,
          senderBot: false,
          timestamp: Date.now(),
        },
        () => ({ route: null, reason }),
        queueConfig(),
      );
      if (admission.status !== 'not_needed') throw Error();
      const id = admission.messageId;
      const item = traces.routing(scope, id)!;
      expect(item.reason).toBe(reason);
      expect(JSON.stringify(item)).not.toContain('Секретная реплика');
      expect(traces.routing(scope, id, item.receivedAt + 86400000)).toBeNull();
      db.prepare('UPDATE routing_diagnostics SET restriction=NULL WHERE message_id=?').run(id);
      expect(traces.routing(scope, id)?.reason).toBe('restricted');
      db.prepare(
        "INSERT INTO recap_recovery_sources(message_id,chat_id,generation,outcome) VALUES(?,?,?,'deleted')",
      ).run(id, scope.chatId, scope.generation);
      expect(traces.routing(scope, id)).toBeNull();
    }
    queue.release('test');
  } finally {
    db.close();
    await storage.close();
    files.cleanup();
  }
});
