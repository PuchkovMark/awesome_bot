import type { ConnectionScope, PublishedPart } from '../contracts/index';
import type { DocumentChoice } from '../contracts/message-document';
import type { Database } from 'better-sqlite3';
import type { ContextMessage } from './context-types';
import type { ExchangeFormat } from '../documents/converter';
import type { Storage } from './types';
import { lifecycleBackend } from './lifecycle-store';
import { historySourcesVisible } from './history-retention-store';
import { readMessagePhotoMetadata } from './messages';

export interface DocumentPrompt {
  readonly edit?: boolean;
  readonly requestId: number;
  readonly sourceId: number;
  readonly formats: readonly ExchangeFormat[];
  readonly reference?: string;
  readonly choices?: readonly DocumentChoice[];
}

export function recordDocumentOutput(
  db: Database,
  scope: ConnectionScope,
  messageId: string,
  documents: NonNullable<PublishedPart['documents']>,
) {
  db.prepare(
    `INSERT INTO message_documents
     (message_id,chat_id,generation,document_references,reply_has_document,preferred_document)
     SELECT id,chat_id,?,?,0,? FROM messages
     WHERE chat_id=? AND platform_message_id=? AND role='assistant' ON CONFLICT DO NOTHING`,
  ).run(
    scope.generation,
    JSON.stringify(documents.references),
    documents.preferred ?? null,
    scope.chatId,
    messageId,
  );
}

export function recordDocumentPrompt(
  db: Database,
  scope: ConnectionScope,
  messageId: string,
  prompt: DocumentPrompt,
) {
  db.prepare(
    `INSERT INTO document_prompts(prompt_id,request_id,source_id,chat_id,generation,choice)
     SELECT id,?,?,chat_id,?,? FROM messages
     WHERE chat_id=? AND platform_message_id=? AND role='assistant' ON CONFLICT DO NOTHING`,
  ).run(
    prompt.requestId,
    prompt.sourceId,
    scope.generation,
    JSON.stringify(prompt),
    scope.chatId,
    messageId,
  );
}

export function documentSources(storage: Storage) {
  const lifecycle = lifecycleBackend(storage);
  return {
    photo(scope: ConnectionScope, id: number) {
      return lifecycle.transaction(scope, (db) =>
        historySourcesVisible(db, scope.chatId, [id])
          ? readMessagePhotoMetadata(db, scope, id)
          : undefined,
      );
    },
    metadata(scope: ConnectionScope, id: number) {
      return lifecycle.transaction(scope, (db) => {
        if (!historySourcesVisible(db, scope.chatId, [id])) return;
        const row = db
          .prepare(
            `SELECT document_references AS refs,reply_has_document AS reply,preferred_document AS preferred
          FROM message_documents WHERE message_id=? AND chat_id=? AND generation=?`,
          )
          .get(id, scope.chatId, scope.generation) as
          { refs: string; reply: number; preferred: string | null } | undefined;
        return (
          row && {
            refs: JSON.parse(row.refs) as readonly (string | null)[],
            reply: row.reply === 1,
            preferred: row.preferred,
          }
        );
      });
    },
    prompt(scope: ConnectionScope, question: ContextMessage) {
      if (!question.replyToMessageId) return;
      return lifecycle.transaction(scope, (db) => {
        const prompt = db
          .prepare(
            `SELECT p.prompt_id AS id,p.choice,p.request_id AS request,p.source_id AS source
           FROM document_prompts p JOIN messages a ON a.id=p.prompt_id
           JOIN messages r ON r.id=p.request_id AND r.chat_id=p.chat_id
           WHERE p.chat_id=? AND p.generation=? AND a.platform_message_id=? AND r.user_id=?
           AND (p.consumed_by IS NULL OR p.consumed_by=?)`,
          )
          .get(
            scope.chatId,
            scope.generation,
            question.replyToMessageId,
            question.userId,
            question.id,
          ) as { id: number; choice: string; request: number; source: number } | undefined;
        if (
          !prompt ||
          !historySourcesVisible(db, scope.chatId, [
            ...new Set([prompt.id, prompt.request, prompt.source, question.id]),
          ])
        )
          return;
        return { id: prompt.id, data: JSON.parse(prompt.choice) as DocumentPrompt };
      });
    },
    consumePrompt(scope: ConnectionScope, id: number, question: ContextMessage) {
      return lifecycle.transaction(
        scope,
        (db) =>
          db
            .prepare(
              `UPDATE document_prompts SET consumed_by=?
           WHERE prompt_id=? AND chat_id=? AND generation=?
           AND (consumed_by IS NULL OR consumed_by=?)
           AND EXISTS(SELECT 1 FROM messages r WHERE r.id=request_id AND r.user_id=?)`,
            )
            .run(question.id, id, scope.chatId, scope.generation, question.id, question.userId)
            .changes === 1,
      );
    },
    visible(scope: ConnectionScope, ids: readonly number[]) {
      try {
        return lifecycle.transaction(scope, (db) => historySourcesVisible(db, scope.chatId, ids));
      } catch {
        return false;
      }
    },
  };
}
