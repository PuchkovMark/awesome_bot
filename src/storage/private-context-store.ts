import type { Database } from 'better-sqlite3';
import type { ConnectionScope } from '../contracts/lifecycle';
import type { ConversationResult } from '../core/context/private-conversation';
import { historyBounds, historySourcesVisible } from './history-retention-store';
import { lifecycleBackend } from './lifecycle-store';
import { privateNumber } from './private-context-scope';
import { noteFor } from './private-context-memory';
import { directQuestion, previousReadCurrent, readPrevious } from './private-context-read';
import { details } from './private-contexts';

export function privateContextStore(storage: object) {
  const life = lifecycleBackend(storage);
  return {
    responseCurrent(scope: ConnectionScope, result: ConversationResult) {
      try {
        return life.transaction(scope, (db) => {
          if (result.kind === 'notice' || result.kind === 'deleted' || result.kind === 'compress')
            return true;
          if (result.kind === 'confirm')
            return !!db
              .prepare(
                'SELECT 1 FROM private_context_confirmations WHERE chat_id=? AND generation=? AND code=? AND expires_at>?',
              )
              .get(scope.chatId, scope.generation, result.code, Date.now());
          const shown = result.kind === 'list' ? result.items : [result];
          return (
            db
              .prepare(
                `SELECT count(*) FROM private_contexts c JOIN json_each(?) i
                 ON c.number=json_extract(i.value,'$.number') AND c.title=json_extract(i.value,'$.title')
                 WHERE c.chat_id=? AND c.generation=?`,
              )
              .pluck()
              .get(JSON.stringify(shown), scope.chatId, scope.generation) === shown.length
          );
        });
      } catch {
        return false;
      }
    },
    compression(
      scope: ConnectionScope,
      command: Extract<ConversationResult, { kind: 'compress' }>,
    ) {
      const key = { ...scope, number: command.number };
      return life.transaction(scope, (db) => {
        const state = details(db, key);
        const valid = (database: Database) =>
          !!database
            .prepare(
              `SELECT 1 FROM private_context_heads h JOIN chats c USING(chat_id)
     WHERE h.chat_id=@chatId AND h.generation=@generation AND h.active=@number AND h.revision=@epoch AND c.enabled=1 AND c.response_mode<>'silent'`,
            )
            .get({ ...key, epoch: command.epoch }) &&
          historySourcesVisible(database, scope.chatId, [command.id]) &&
          JSON.stringify(details(database, key)) === JSON.stringify(state);
        if (!state || !valid(db)) return;
        const note = noteFor(db, scope, command.number, command.id);
        const bounds = historyBounds(db, scope.chatId);
        const rows = db
          .prepare(
            `SELECT m.id,m.role,m.timestamp,m.text FROM context_visible_messages m WHERE m.chat_id=? AND m.id>? AND m.id<? AND m.timestamp>? AND m.purpose='conversation' ORDER BY m.id`,
          )
          .all(
            scope.chatId,
            Math.max(bounds.clearedThrough, note?.through ?? 0),
            command.id,
            bounds.expiredThrough,
          ) as { id: number; role: string; timestamp: number; text: string }[];
        const ids = [...(note?.sources ?? []), ...rows.map((row) => row.id)];
        const current = (database: Database) =>
          valid(database) && historySourcesVisible(database, scope.chatId, ids);
        return {
          previous: note?.text,
          rows,
          current() {
            try {
              return life.transaction(scope, current);
            } catch {
              return false;
            }
          },
          save(text: string) {
            return life.transaction(scope, (database) => {
              if (!current(database) || !rows.length || !text.trim()) return false;
              const saved = database
                .prepare(
                  'INSERT OR REPLACE INTO private_context_notes(chat_id,generation,number,through_id,text) VALUES(?,?,?,?,?)',
                )
                .run(scope.chatId, scope.generation, command.number, rows.at(-1)!.id, text);
              database
                .prepare('INSERT INTO private_note_sources SELECT ?,value FROM json_each(?)')
                .run(saved.lastInsertRowid, JSON.stringify(ids));
              return true;
            });
          },
        };
      });
    },
    number(scope: ConnectionScope) {
      return life.transaction(scope, (db) => privateNumber(db, scope));
    },
    canRead(scope: ConnectionScope, messageId: number) {
      return life.transaction(scope, (db) => !!directQuestion(db, scope, messageId));
    },
    read(scope: ConnectionScope, messageId: number, reference: string, query: string) {
      return life.transaction(scope, (db) => readPrevious(db, scope, messageId, reference, query));
    },
    current(scope: ConnectionScope, messageId: number, receipt?: string) {
      try {
        return life.transaction(
          scope,
          (db) =>
            historySourcesVisible(db, scope.chatId, [messageId]) &&
            previousReadCurrent(db, scope, messageId, receipt),
        );
      } catch {
        return false;
      }
    },
  };
}
