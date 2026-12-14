import type { ConnectionScope, UserId } from '../../src/contracts/index';
import { openStorage } from '../../src/storage/index';
import { lifecycleBackend } from '../../src/storage/lifecycle-store';
import { scopeFor } from './connection-scope';
import { storageFixture } from './storage-fixture';

export async function searchStorage() {
  const files = storageFixture();
  let storage = await openStorage(files.path);
  let scope = scopeFor(storage, 'vk:chat');
  const owner = 'vk:alice';
  async function append(
    id: string,
    user: UserId = owner,
    reply?: string,
    text = 'подбор',
    target: ConnectionScope = scope,
  ) {
    return (
      await storage.messages.append(target, {
        chatId: target.chatId,
        userId: user,
        role: user === 'vk:bot' ? 'assistant' : 'user',
        timestamp: Date.now(),
        messageId: id,
        authorName: '',
        text,
        ...(reply && { replyToMessageId: reply }),
      })
    ).id;
  }
  return {
    files,
    owner: owner as UserId,
    get storage() {
      return storage;
    },
    get scope() {
      return scope;
    },
    append,
    transact<T>(operation: (db: import('better-sqlite3').Database) => T) {
      return lifecycleBackend(storage).transaction(scope, operation);
    },
    async reopen() {
      await storage.close();
      storage = await openStorage(files.path);
      scope = scopeFor(storage, scope.chatId);
    },
    async close() {
      await storage.close();
      files.cleanup();
    },
  };
}
