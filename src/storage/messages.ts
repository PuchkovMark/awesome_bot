import { attachPrivateMessage } from './private-context-scope';
import { historyAppended } from './history-wakeup';
import type { Database } from 'better-sqlite3';
import type { ConnectionScope } from '../contracts/lifecycle';
import { historyBounds } from './history-retention-store';
import type {
  SyncStore,
  AppendResult,
  MessageInput,
  MessageStore,
  StoredMessage,
} from './legacy-types';
import type { Connection } from './connection';
import { compositeId, object, requireInput, string, timestamp } from './validation';

const fields = [
  'chatId',
  'messageId',
  'userId',
  'authorName',
  'role',
  'text',
  'replyToMessageId',
  'timestamp',
  'attachmentCount',
  'attachmentMetadata',
  'forwardedSources',
  'photoReferences',
  'voiceRecording',
  'replyHasPhoto',
  'documentReferences',
  'replyHasDocument',
  'isGroupChat',
  'senderBot',
];
export function validateMessage(message: MessageInput): void {
  object(message, fields);
  compositeId(message.chatId);
  compositeId(message.userId);
  requireInput(
    message.chatId.slice(0, message.chatId.indexOf(':')) ===
      message.userId.slice(0, message.userId.indexOf(':')),
  );
  string(message.messageId, true);
  string(message.authorName);
  string(message.text);
  requireInput(message.role === 'user' || message.role === 'assistant');
  if (message.isGroupChat !== undefined) requireInput(typeof message.isGroupChat === 'boolean');
  if (message.senderBot !== undefined)
    requireInput([true, false, 'unknown'].includes(message.senderBot));
  timestamp(message.timestamp);
  if (message.attachmentCount !== undefined && message.attachmentCount !== null)
    requireInput(Number.isSafeInteger(message.attachmentCount) && message.attachmentCount >= 0);
  if (message.attachmentMetadata) {
    requireInput(message.isGroupChat === true && Array.isArray(message.attachmentMetadata));
    let last = 0;
    for (const item of message.attachmentMetadata) {
      object(item, ['kind', 'position', 'reference', 'name']);
      requireInput(typeof item.kind === 'string' && ['doc', 'photo', 'video'].includes(item.kind));
      requireInput(
        typeof item.position === 'number' &&
          Number.isSafeInteger(item.position) &&
          item.position > last &&
          item.position <= (message.attachmentCount ?? 0),
      );
      if (item.reference !== undefined)
        requireInput(typeof item.reference === 'string' && /^[\w:-]{1,64}$/u.test(item.reference));
      if (item.name !== undefined)
        requireInput(
          typeof item.name === 'string' &&
            item.name.length <= 220 &&
            !/[:/\\\p{Cc}]/u.test(item.name),
        );
      last = item.position;
    }
  }
  if (message.forwardedSources) {
    requireInput(
      message.isGroupChat === true &&
        Array.isArray(message.forwardedSources) &&
        message.forwardedSources.length <= 101,
    );
    for (const r of message.forwardedSources)
      if (r !== null) {
        object(r, ['messageId', 'userId', 'timestamp']);
        string(r.messageId, true);
        compositeId(r.userId);
        timestamp(r.timestamp);
      }
  }
  if ('replyToMessageId' in message) string(message.replyToMessageId, true);
  for (const refs of [message.photoReferences, message.documentReferences])
    if (refs !== undefined)
      requireInput(
        Array.isArray(refs) &&
          refs.length <= (message.attachmentCount ?? 0) &&
          refs.every(
            (reference) =>
              reference === null ||
              (typeof reference === 'string' && /^[\w:-]{1,64}$/u.test(reference)),
          ),
      );
  if (message.replyHasPhoto !== undefined) requireInput(message.replyHasPhoto === true);
  if (message.replyHasDocument !== undefined) requireInput(message.replyHasDocument === true);
  const recording = message.voiceRecording;
  if (recording !== undefined) {
    object(recording, ['reference', 'transcript']);
    requireInput((message.attachmentCount ?? 0) > 0);
    if (recording.reference !== undefined)
      requireInput(
        typeof recording.reference === 'string' && /^[\w:-]{1,64}$/u.test(recording.reference),
      );
    object(recording.transcript, ['state', 'text']);
    if (recording.transcript.state === 'ready')
      requireInput(
        typeof recording.transcript.text === 'string' &&
          !!recording.transcript.text.trim() &&
          recording.transcript.text.length <= 16_384,
      );
    else
      requireInput(
        ['absent', 'pending', 'empty', 'error'].includes(recording.transcript.state) &&
          !('text' in recording.transcript),
      );
  }
}
const columns = `id, chat_id AS chatId, platform_message_id AS messageId,
  user_id AS userId, author_name AS authorName, role, text,
  reply_to_message_id AS replyToMessageId, timestamp, purpose, attachment_count AS attachmentCount`;
type MessageRow = Omit<StoredMessage, 'replyToMessageId'> & { replyToMessageId: string | null };

export function readMessagePhotoMetadata(db: Database, scope: ConnectionScope, id: number) {
  const row = db
    .prepare(
      `SELECT photo_references AS refs,reply_has_photo AS replyHasPhoto FROM message_photos
     WHERE chat_id=? AND generation=? AND message_id=?`,
    )
    .get(scope.chatId, scope.generation, id) as { refs: string; replyHasPhoto: number } | undefined;
  return (
    row && {
      refs: JSON.parse(row.refs) as readonly (string | null)[],
      replyHasPhoto: row.replyHasPhoto === 1,
    }
  );
}
function fromRow(row: MessageRow): StoredMessage {
  const { replyToMessageId, ...message } = row;
  return replyToMessageId === null ? message : { ...message, replyToMessageId };
}

function assignAuthorNumber(db: Database, message: MessageInput) {
  db.prepare(
    `INSERT INTO chat_author_labels(chat_id,generation,user_id,author_number)
    SELECT c.chat_id,c.generation,@userId,(
      SELECT max(c.erased_author_number,coalesce(max(a.author_number),0))+1 FROM chat_author_labels a
      WHERE a.chat_id=c.chat_id AND a.generation=c.generation
    )
    FROM chat_connections c WHERE c.chat_id=@chatId AND NOT EXISTS (
      SELECT 1 FROM chat_author_labels a
      WHERE a.chat_id=c.chat_id AND a.generation=c.generation AND a.user_id=@userId
    )`,
  ).run({ chatId: message.chatId, userId: message.userId });
}

export function appendMessage(db: Database, message: MessageInput): AppendResult {
  validateMessage(message);
  const hasPhotoMetadata = message.photoReferences !== undefined || message.replyHasPhoto;
  const hasDocuments = message.documentReferences !== undefined || message.replyHasDocument;
  if (
    message.attachmentMetadata ||
    hasPhotoMetadata ||
    hasDocuments ||
    message.voiceRecording ||
    message.forwardedSources
  )
    requireInput(db.inTransaction);
  const inserted = db
    .prepare(
      `INSERT INTO messages
    (chat_id, platform_message_id, user_id, author_name, role, text, reply_to_message_id, timestamp, attachment_count, sender_bot)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(chat_id, platform_message_id) DO NOTHING RETURNING id`,
    )
    .get(
      message.chatId,
      message.messageId,
      message.userId,
      message.authorName,
      message.role,
      message.text,
      message.replyToMessageId ?? null,
      message.timestamp,
      message.attachmentCount ?? null,
      typeof message.senderBot === 'boolean' ? Number(message.senderBot) : null,
    ) as { id: number } | undefined;
  if (inserted) {
    attachPrivateMessage(db, message, inserted.id);
    if (message.forwardedSources?.length) {
      const original = db
        .prepare(
          `SELECT id FROM context_visible_messages WHERE chat_id=? AND platform_message_id=? AND user_id=? AND timestamp=? AND purpose='conversation' AND id<?`,
        )
        .pluck();
      const sources = message.forwardedSources.map((r) =>
        r
          ? (original.get(message.chatId, r.messageId, r.userId, r.timestamp, inserted.id) ?? null)
          : null,
      );
      db.prepare('UPDATE messages SET forwarded_sources=? WHERE id=?').run(
        JSON.stringify([...new Set(sources)]),
        inserted.id,
      );
    }
    if (message.attachmentMetadata?.length) {
      const insert = db.prepare(
        'INSERT INTO message_attachments(message_id,chat_id,generation,position,kind,name,reference) ' +
          "SELECT ?,chat_id,generation,?,?,?,? FROM chat_connections WHERE chat_id=? AND state='active'",
      );
      for (const item of message.attachmentMetadata)
        requireInput(
          insert.run(
            inserted.id,
            item.position,
            item.kind,
            item.name ?? null,
            item.reference ?? null,
            message.chatId,
          ).changes === 1,
        );
    }
    if (hasPhotoMetadata) {
      const result = db
        .prepare(
          `INSERT INTO message_photos(message_id,chat_id,generation,photo_references,reply_has_photo)
          SELECT ?,chat_id,generation,?,? FROM chat_connections WHERE chat_id=? AND state='active'`,
        )
        .run(
          inserted.id,
          JSON.stringify(message.photoReferences ?? []),
          Number(message.replyHasPhoto === true),
          message.chatId,
        );
      requireInput(result.changes === 1);
    }
    if (hasDocuments) {
      const result = db
        .prepare(
          `INSERT INTO message_documents(message_id,chat_id,generation,document_references,reply_has_document)
        SELECT ?,chat_id,generation,?,? FROM chat_connections WHERE chat_id=? AND state='active'`,
        )
        .run(
          inserted.id,
          JSON.stringify(message.documentReferences ?? []),
          Number(message.replyHasDocument === true),
          message.chatId,
        );
      requireInput(result.changes === 1);
    }
    if (message.voiceRecording) {
      const { reference, transcript } = message.voiceRecording;
      const result = db
        .prepare(
          `INSERT INTO message_voice_recordings(message_id,chat_id,generation,reference,transcript_state,transcript_text)
        SELECT ?,chat_id,generation,?,?,? FROM chat_connections WHERE chat_id=? AND state='active'`,
        )
        .run(
          inserted.id,
          reference ?? null,
          transcript.state,
          transcript.state === 'ready' ? transcript.text : null,
          message.chatId,
        );
      requireInput(result.changes === 1);
    }
    if (message.isGroupChat && message.role === 'user') {
      requireInput(db.inTransaction);
      assignAuthorNumber(db, message);
    }
    historyAppended(db);
    return { status: 'inserted', id: inserted.id };
  }
  const existing = db
    .prepare('SELECT id FROM messages WHERE chat_id = ? AND platform_message_id = ?')
    .get(message.chatId, message.messageId) as { id: number };
  return { status: 'duplicate', id: existing.id };
}

export function createMessageStore(
  connection: Connection,
  contextOnly = false,
): SyncStore<MessageStore> {
  return {
    append(message) {
      return connection.run((db) =>
        !db.inTransaction &&
        (message.attachmentMetadata !== undefined ||
          message.photoReferences !== undefined ||
          message.replyHasPhoto ||
          message.documentReferences !== undefined ||
          message.replyHasDocument ||
          message.voiceRecording)
          ? db.transaction(() => appendMessage(db, message))()
          : appendMessage(db, message),
      );
    },
    list(chatId, query) {
      return connection.run((db) => {
        compositeId(chatId);
        object(query, ['limit', 'from', 'to']);
        requireInput(Number.isSafeInteger(query.limit) && query.limit > 0);
        if ('from' in query) timestamp(query.from);
        if ('to' in query) timestamp(query.to);
        if (query.from !== undefined && query.to !== undefined) requireInput(query.from < query.to);
        const bounds = historyBounds(db, chatId);
        const rows = db
          .prepare(
            `SELECT ${columns} FROM context_visible_messages WHERE chat_id = ? ${contextOnly ? "AND purpose='conversation'" : ''}
          AND id > ? AND timestamp > ?
          AND (? IS NULL OR timestamp >= ?) AND (? IS NULL OR timestamp < ?)
          ORDER BY timestamp DESC, id DESC LIMIT ?`,
          )
          .all(
            chatId,
            bounds.clearedThrough,
            bounds.expiredThrough,
            query.from ?? null,
            query.from ?? null,
            query.to ?? null,
            query.to ?? null,
            query.limit,
          ) as MessageRow[];
        return rows.reverse().map(fromRow);
      });
    },
  };
}

/** Ограниченное чтение по ссылке; проверку подлинной scope выполняет вызывающий backend. */
export function readMessage(
  db: import('better-sqlite3').Database,
  chatId: string,
  id: number,
): StoredMessage | null {
  requireInput(Number.isSafeInteger(id) && id > 0);
  const bounds = historyBounds(db, chatId);
  const row = db
    .prepare(
      `SELECT ${columns} FROM context_visible_messages WHERE chat_id=? AND id=? AND id>? AND timestamp>?`,
    )
    .get(chatId, id, bounds.clearedThrough, bounds.expiredThrough) as MessageRow | undefined;
  return row ? fromRow(row) : null;
}
