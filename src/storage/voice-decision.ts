import type { Database } from 'better-sqlite3';
import type { ConnectionScope, UserId } from '../contracts/index';
import type { VoiceTranscript } from '../contracts/voice-message';
import type { MessageInput } from './types';
import { speechDisclosed } from './chat-disclosure-store';
import { historySourcesVisible } from './history-retention-store';
export interface RecordingRow {
  readonly position: number;
  readonly reference: string | null;
  readonly state: 'pending' | 'confirmed' | 'failed' | 'cancelled' | 'legacy';
  readonly transcriptState: VoiceTranscript['state'];
  readonly text: string | null;
  readonly caption: string | null;
  readonly version: number | null;
  readonly receivedAt: number | null;
  readonly messageId: string;
  readonly userId: UserId;
  readonly timestamp: number;
}
export function read(db: Database, scope: ConnectionScope, id: number) {
  return db
    .prepare(
      `SELECT v.position,v.reference,v.state,v.transcript_state AS transcriptState,
    coalesce(v.transcript_text,v.recognition) AS text,v.caption,v.disclosure_version AS version,v.received_at AS receivedAt,
    m.platform_message_id AS messageId,m.user_id AS userId,m.timestamp
    FROM message_voice_recordings v JOIN messages m ON m.id=v.message_id AND m.chat_id=v.chat_id
    WHERE v.chat_id=? AND v.generation=? AND v.message_id=? ORDER BY v.position`,
    )
    .all(scope.chatId, scope.generation, id) as RecordingRow[];
}
export function enabled(db: Database, scope: ConnectionScope) {
  return db.prepare('SELECT enabled FROM chats WHERE chat_id=?').pluck().get(scope.chatId) === 1;
}
export function visible(db: Database, scope: ConnectionScope, id: number, version: number) {
  return (
    enabled(db, scope) &&
    speechDisclosed(db, scope, version) &&
    historySourcesVisible(db, scope.chatId, [id])
  );
}

export function claimVoiceDecision(
  db: Database,
  scope: ConnectionScope,
  id: number,
  input: MessageInput,
) {
  const rows = read(db, scope, id);
  const first = rows[0];
  if (
    !first?.version ||
    first.receivedAt === null ||
    !visible(db, scope, id, first.version) ||
    first.messageId !== input.messageId ||
    first.userId !== input.userId ||
    first.caption !== input.text ||
    first.timestamp !== input.timestamp ||
    rows.some((r) => r.state === 'cancelled' || r.state === 'pending')
  )
    return;
  const claim = db
    .prepare(
      `UPDATE message_voice_recordings SET decided=1
    WHERE message_id=? AND chat_id=? AND generation=? AND decided=0`,
    )
    .run(id, scope.chatId, scope.generation);
  return claim.changes ? first.receivedAt : undefined;
}
