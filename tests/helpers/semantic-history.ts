import { openStorage } from '../../src/storage/index';
import { scopeFor } from './connection-scope';
import { semanticHistoryStore } from '../../src/storage/semantic-history-store';
import type { HistoryEncoder } from '../../src/embeddings/e5';
export async function semanticFixture(path = ':memory:') {
  const storage = await openStorage(path);
  const scope = scopeFor(storage, 'test:room');
  await storage.chats.create(scope, {
    enabled: true,
    responseMode: 'normal',
    timezone: 'UTC',
    createdAt: 0,
  });
  let sequence = 0;
  const store = semanticHistoryStore(storage);
  async function append(text: string, replyToMessageId?: string) {
    const n = ++sequence;
    return (
      await storage.messages.append(scope, {
        chatId: scope.chatId,
        userId: 'test:user',
        authorName: 'Саша',
        role: 'user',
        isGroupChat: true,
        timestamp: n,
        messageId: String(n),
        text,
        ...(replyToMessageId && { replyToMessageId }),
      })
    ).id;
  }
  async function drain(encoder: HistoryEncoder) {
    store.prepare(scope, true);
    let batch;
    while ((batch = store.take(scope, true, Date.now() + 60001))) {
      const vectors = await encoder.encode(
        'passage',
        batch.rows.map((row) => row.text),
      );
      store.finish(scope, batch, vectors);
    }
  }
  return { storage, scope, store, append, drain };
}
