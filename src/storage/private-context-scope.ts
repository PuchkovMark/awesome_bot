import { privateContextViews } from './migrations/114-private-contexts';
import type { Database } from 'better-sqlite3';
import type { ConnectionScope } from '../contracts/lifecycle';
import type { MessageInput } from './legacy-types';
import { StorageError } from './errors';

// Область задания выдаётся заново при захвате очереди. Выбор пользователя может измениться
// во время сетевого запроса, но не меняет уже назначенное задание.
const assignments = new WeakMap<ConnectionScope, number>();
const transactions = new WeakMap<Database, ConnectionScope>();

export function installPrivateContextScope(db: Database) {
  db.function('private_context_number', (chat: unknown) => {
    const scope = transactions.get(db);
    return scope && scope.chatId === chat ? (assignments.get(scope) ?? null) : null;
  });
  db.exec(privateContextViews(true));
}

export function inPrivateScope<T>(db: Database, scope: ConnectionScope, operation: () => T) {
  const previous = transactions.get(db);
  transactions.set(db, scope);
  try {
    return operation();
  } finally {
    if (previous) transactions.set(db, previous);
    else transactions.delete(db);
  }
}

export function scopedHistory(db: Database, chatId: string) {
  return transactions.get(db)?.chatId === chatId;
}

export function privateNumber(db: Database, scope: ConnectionScope): number | null {
  return (
    assignments.get(scope) ??
    (db
      .prepare('SELECT active FROM private_context_heads WHERE chat_id=? AND generation=?')
      .pluck()
      .get(scope.chatId, scope.generation) as number | undefined) ??
    null
  );
}

export function bindPrivateWork(db: Database, scope: ConnectionScope, messageId: number) {
  const row = db
    .prepare(
      `SELECT p.number FROM private_context_heads h
    LEFT JOIN private_context_messages p ON p.chat_id=h.chat_id AND p.generation=h.generation AND p.message_id=?
    WHERE h.chat_id=? AND h.generation=?`,
    )
    .get(messageId, scope.chatId, scope.generation) as { number: number | null } | undefined;
  // Недоказанная принадлежность никогда не разрешает читать текущий разговор.
  if (row) assignments.set(scope, row.number ?? -1);
}

export function ensurePrivateContext(db: Database, chatId: string, now: number) {
  const added = db
    .prepare(
      `INSERT OR IGNORE INTO private_context_heads(chat_id,generation,active,highest)
    SELECT chat_id,generation,1,1 FROM chat_connections WHERE chat_id=? AND state='active'`,
    )
    .run(chatId);
  if (!added.changes) return;
  db.prepare(
    `INSERT INTO private_contexts(chat_id,generation,number,title,created_at)
    SELECT chat_id,generation,1,'Разговор №1',? FROM private_context_heads WHERE chat_id=?`,
  ).run(now, chatId);
  db.prepare(
    `INSERT INTO private_context_messages SELECT m.id,h.chat_id,h.generation,1
    FROM private_context_heads h JOIN personal_visible_messages m USING(chat_id)
    WHERE h.chat_id=? AND (m.role='assistant' OR m.user_id=h.chat_id)`,
  ).run(chatId);
}

export function attachPrivateMessage(db: Database, message: MessageInput, id: number) {
  if (message.isGroupChat || (message.role === 'user' && message.chatId !== message.userId)) return;
  if (message.role === 'user' && message.userId === message.chatId)
    ensurePrivateContext(db, message.chatId, message.timestamp);
  const scope = transactions.get(db);
  const pinned = scope && scope.chatId === message.chatId ? assignments.get(scope) : undefined;
  const attached = db
    .prepare(
      `INSERT OR IGNORE INTO private_context_messages
    SELECT ?,h.chat_id,h.generation,c.number FROM private_context_heads h JOIN private_contexts c USING(chat_id,generation)
    WHERE h.chat_id=? AND c.number=coalesce(?,h.active)`,
    )
    .run(id, message.chatId, pinned ?? null);
  if (pinned !== undefined && !attached.changes) throw new StorageError('stale_scope');
}
