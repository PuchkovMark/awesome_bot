import { bindPrivateWork, inPrivateScope } from './private-context-scope';
import { switchPrivateReply, discardPrivateInput } from './private-contexts';
import { read, enabled, visible, type RecordingRow } from './voice-decision';
import type { Database } from 'better-sqlite3';
import type { ConnectionScope } from '../contracts/index';
import { usableTranscript, type VoiceRecording } from '../contracts/voice-message';
import { speechDisclosed } from './chat-disclosure-store';
import { acceptsHistoryInput, historySourcesVisible } from './history-retention-store';
import { historyAppended } from './history-wakeup';
import { lifecycleBackend } from './lifecycle-store';
import { appendMessage } from './messages';
import { noteParticipantMessage } from './participant-registry';
import type { MessageInput, Storage } from './types';
import { requireInput } from './validation';

export type InputRecording = VoiceRecording & { readonly position: number };
export function speechText(rows: readonly RecordingRow[]) {
  if (!rows.some((row) => row.text)) return null;
  return rows.map((row) => row.text || '[неразборчиво]').join('\n');
}

// Текст журнала — проекция подписи и подтверждённых фрагментов. Изменение text
// обновляет FTS и отзывает прежний вектор вместе с незавершённой арендой.
function materialize(db: Database, scope: ConnectionScope, id: number) {
  const rows = read(db, scope, id);
  const caption = rows[0]?.caption;
  const transcript = speechText(rows);
  if (caption == null || !transcript) return;
  const text = (caption ? caption + '\n' : '') + 'Голосовое сообщение: ' + transcript;
  const update = db
    .prepare('UPDATE messages SET text=? WHERE id=? AND chat_id=? AND text<>?')
    .run(text, id, scope.chatId, text);
  if (update.changes) {
    db.prepare(
      `DELETE FROM chat_summaries WHERE chat_id=? AND generation=? AND starts_at<=? AND ends_at>?
      AND last_id>=?`,
    ).run(scope.chatId, scope.generation, rows[0]!.timestamp, rows[0]!.timestamp, id);
    historyAppended(db);
  }
}

export function recordingTranscripts(storage: Storage) {
  const lifecycle = lifecycleBackend(storage);
  function assignment(scope: ConnectionScope, id: number) {
    return lifecycle.transaction(scope, (db) => {
      const assigned = lifecycle.restore(scope);
      bindPrivateWork(db, assigned, id);
      return assigned;
    });
  }
  function save(
    db: Database,
    scope: ConnectionScope,
    id: number,
    position: number,
    result: {
      source: 'platform' | 'local' | 'failed';
      text?: string;
      cpuMs?: number;
      durationSeconds?: number;
    },
  ) {
    const row = read(db, scope, id).find((r) => r.position === position);
    if (
      !row?.version ||
      !visible(db, scope, id, row.version) ||
      (row.state !== 'pending' && !(result.source === 'platform' && row.state === 'failed'))
    )
      return false;
    const text = result.text && usableTranscript(result.text);
    if (result.source !== 'failed' && !text) return false;
    const platform = result.source === 'platform';
    const cpu = Number.isSafeInteger(result.cpuMs) && result.cpuMs! >= 0 ? result.cpuMs! : 0;
    const duration = result.durationSeconds ? Math.round(result.durationSeconds * 1000) : null;
    db.prepare(
      `UPDATE message_voice_recordings SET state=?, transcript_state=?, transcript_text=?, recognition=?,
      cpu_ms=cpu_ms+?,duration_ms=coalesce(?,duration_ms)
      WHERE message_id=? AND position=? AND generation=? AND chat_id=?`,
    ).run(
      text ? 'confirmed' : 'failed',
      platform ? 'ready' : row.transcriptState,
      platform ? text : null,
      result.source === 'local' ? text : null,
      cpu,
      duration,
      id,
      position,
      scope.generation,
      scope.chatId,
    );
    if (text) materialize(db, scope, id);
    return true;
  }
  function late(
    db: Database,
    scope: ConnectionScope,
    source: Pick<MessageInput, 'messageId' | 'timestamp' | 'userId' | 'text'>,
    recordings: readonly InputRecording[],
  ) {
    const id = db
      .prepare(
        "SELECT id FROM messages WHERE chat_id=? AND platform_message_id=? AND user_id=? AND timestamp=? AND purpose='conversation'",
      )
      .pluck()
      .get(scope.chatId, source.messageId, source.userId, source.timestamp) as number | undefined;
    if (!id) return;
    const selected = assignment(scope, id);
    return inPrivateScope(db, selected, () => {
      if (!historySourcesVisible(db, scope.chatId, [id])) return;
      const rows = read(db, scope, id);
      if (
        !rows.length ||
        rows.length !== recordings.length ||
        rows.some(
          (row) =>
            !row.version ||
            row.caption !== source.text ||
            !row.reference ||
            !recordings.some((r) => r.position === row.position && r.reference === row.reference),
        )
      )
        return false;
      for (const recording of recordings) {
        const row = rows.find((r) => r.position === recording.position);
        if (
          !row ||
          !row.reference ||
          row.reference !== recording.reference ||
          row.caption !== source.text ||
          recording.transcript.state !== 'ready'
        )
          continue;
        save(db, scope, id, row.position, { source: 'platform', text: recording.transcript.text });
      }
      return true;
    });
  }
  return {
    assignment,
    stage(
      scope: ConnectionScope,
      message: MessageInput,
      recordings: readonly InputRecording[],
      version: number,
      previousRequest: boolean,
      reply?: { author?: import('../contracts').UserId },
    ) {
      return lifecycle.transaction(scope, (db) => {
        if (
          !enabled(db, scope) ||
          !speechDisclosed(db, scope, version) ||
          !acceptsHistoryInput(db, scope, message)
        )
          return;
        requireInput(
          message.chatId === scope.chatId &&
            message.senderBot === false &&
            message.role === 'user' &&
            recordings.length > 0 &&
            recordings.length <= (message.attachmentCount ?? 0),
        );
        const appended = appendMessage(db, message);
        if (appended.status === 'duplicate') {
          late(db, scope, message, recordings);
          return appended;
        }
        // Выбор меняется при приёме, до ожидания распознавания. Поздний текст его не меняет.
        if (
          reply &&
          (!message.replyToMessageId ||
            !switchPrivateReply(db, scope, appended.id, message.replyToMessageId, reply.author))
        ) {
          discardPrivateInput(db, appended.id);
          return { status: 'unavailable' as const, id: appended.id };
        }
        const now = Date.now();
        if (message.isGroupChat)
          noteParticipantMessage(db, scope, message.userId, message.timestamp);
        const insert = db.prepare(`INSERT INTO message_voice_recordings
          (message_id,chat_id,generation,position,reference,transcript_state,transcript_text,state,caption,disclosure_version,received_at,
           decided,duration_ms,previous_request) VALUES (?,?,?,?,?,?,?,?,?,?,?,0,?,?)`);
        for (const [index, recording] of recordings.entries()) {
          requireInput(
            Number.isSafeInteger(recording.position) &&
              recording.position >= 0 &&
              recording.position < (message.attachmentCount ?? 0) &&
              (recording.reference === undefined || /^[\w:-]{1,64}$/u.test(recording.reference)),
          );
          const state = recording.transcript.state;
          const text =
            recording.transcript.state === 'ready'
              ? usableTranscript(recording.transcript.text)
              : null;
          const duration = Math.round((recording.durationSeconds ?? 0) * 1000);
          insert.run(
            appended.id,
            scope.chatId,
            scope.generation,
            recording.position,
            recording.reference ?? null,
            !text && state === 'ready' ? 'empty' : state,
            text,
            text ? 'confirmed' : 'pending',
            message.text,
            version,
            now,
            Number.isSafeInteger(duration) && duration > 0 ? duration : null,
            Number(!text && index === 0 && previousRequest),
          );
        }
        materialize(db, scope, appended.id);
        return appended;
      });
    },
    late(
      scope: ConnectionScope,
      source: Parameters<typeof late>[2],
      recordings: readonly InputRecording[],
    ) {
      return lifecycle.transaction(scope, (db) => late(db, scope, source, recordings));
    },
    get(scope: ConnectionScope, id: number) {
      return lifecycle.transaction(scope, (db) => {
        if (!enabled(db, scope) || !historySourcesVisible(db, scope.chatId, [id])) return [];
        const rows = read(db, scope, id);
        if (
          rows.some(
            (r) =>
              r.state === 'cancelled' ||
              (r.version !== null && !speechDisclosed(db, scope, r.version)),
          )
        )
          return [];
        return rows;
      });
    },
    save(scope: ConnectionScope, id: number, position: number, result: Parameters<typeof save>[4]) {
      return lifecycle.transaction(scope, (db) => save(db, scope, id, position, result));
    },
    pending(scope: ConnectionScope) {
      return lifecycle.transaction(scope, (db) => {
        if (!enabled(db, scope)) return [];
        return db
          .prepare(
            `SELECT DISTINCT message_id FROM message_voice_recordings WHERE chat_id=? AND generation=? AND state='pending'
          ORDER BY message_id LIMIT 32`,
          )
          .pluck()
          .all(scope.chatId, scope.generation) as number[];
      });
    },
    cancel(scope: ConnectionScope, id: number) {
      lifecycle.transaction(scope, (db) =>
        db
          .prepare(
            `UPDATE message_voice_recordings SET state='cancelled',decided=1
        WHERE message_id=? AND chat_id=? AND generation=? AND state='pending'`,
          )
          .run(id, scope.chatId, scope.generation),
      );
    },
  };
}
