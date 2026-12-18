import type { ChatId, ConnectionScope } from '../../src/contracts';
import type { ConversationCommand } from '../../src/core/context/private-conversation';
import { openStorage } from '../../src/storage';
import { lifecycleBackend } from '../../src/storage/lifecycle-store';
import { applyConversationCommand } from '../../src/storage/private-contexts';
import { privateContextStore } from '../../src/storage/private-context-store';
import { reminderStore } from '../../src/storage/reminder-store';
import { scopeFor } from './connection-scope';

export async function privateFixture(path = ':memory:', chatId: ChatId = 'vk:41') {
  const storage = await openStorage(path);
  const scope = scopeFor(storage, chatId);
  const backend = lifecycleBackend(storage);
  const store = privateContextStore(storage);
  const now = Date.now();
  await storage.chats.create(scope, { createdAt: now, enabled: true, responseMode: 'normal' });
  let n = 0;
  const append = async (
    text: string,
    options: { file?: string; scope?: ConnectionScope; bot?: boolean } = {},
  ) => {
    const messageId = 'message-' + ++n;
    const result = await storage.messages.append(options.scope ?? scope, {
      chatId,
      messageId,
      userId: options.bot ? 'vk:-314' : chatId,
      text,
      role: options.bot ? 'assistant' : 'user',
      authorName: options.bot ? 'Пенёк' : 'Ирина',
      timestamp: now + n,
      senderBot: !!options.bot,
      isGroupChat: false,
      ...(options.file && { attachmentCount: 1, documentReferences: [options.file] }),
    });
    return { id: result.id, messageId };
  };
  async function command(action: ConversationCommand, at = now) {
    const input = await append('Управление личными разговорами');
    return backend.transaction(scope, (db) => {
      db.prepare("UPDATE messages SET purpose='service_notice' WHERE id=?").run(input.id);
      return applyConversationCommand(db, scope, input.id, chatId, action, at);
    });
  }
  const reminders = reminderStore(storage);
  const recipient = { scope, userId: chatId };
  const remind = (messageId: string, text: string, dueAt = now + 60_000) => {
    const result = reminders.create(
      recipient,
      { scope, messageId, originAt: now },
      { text, dueAt, timezone: 'UTC', confirmation: () => ['Подтверждено'] },
      now,
    );
    if (!result || result.kind !== 'created') throw Error('Не создано напоминание');
    return result.item;
  };
  async function warning(number: number) {
    const result = await command({ kind: 'delete', number });
    if (result.kind !== 'confirm') throw Error('Не получен код');
    return result;
  }
  return {
    now,
    storage,
    scope,
    chatId,
    backend,
    store,
    command,
    append,
    reminders,
    remind,
    recipient,
    warning,
  };
}
