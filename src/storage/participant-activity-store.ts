import { randomUUID } from 'node:crypto';
import type { Database } from 'better-sqlite3';
import type { MetricsScope } from '../contracts/chat-metrics';
import type { UserId } from '../contracts/identifiers';

type Change = 'present' | 'left' | 'removed';

export function observeRoster(db: Database, scope: MetricsScope, members: string, at: number) {
  const { chatId, generation } = scope;
  const previous = db
    .prepare(
      'SELECT baseline_at FROM participant_activity_collection WHERE chat_id=? AND generation=?',
    )
    .pluck()
    .get(chatId, generation) as number | null;
  if (previous != null && previous <= at) {
    db.prepare(
      `WITH current(user) AS (SELECT json_extract(value,'$.userId') FROM json_each(@members)),
      changes(user,change,observed) AS (
        SELECT user,'joined',p.status_observed_at FROM current LEFT JOIN chat_participants p
          ON p.chat_id=@chat AND p.user_id=current.user WHERE p.status IS NOT 'present'
        UNION ALL SELECT p.user_id,'absent',p.status_observed_at FROM chat_participants p
          WHERE p.chat_id=@chat AND p.status='present' AND NOT EXISTS(SELECT 1 FROM current WHERE user=p.user_id)
      ) INSERT INTO participant_movements SELECT @chat,@generation,user,change,min(@at,max(@previous,coalesce(observed,0))),@at,0 FROM changes`,
    ).run({ chat: chatId, generation, members, previous, at });
  }
  db.prepare(
    'UPDATE participant_activity_collection SET baseline_at=? WHERE chat_id=? AND generation=?',
  ).run(at, chatId, generation);
  db.prepare(
    "UPDATE participant_activity_gaps SET ended_at=max(started_at,?) WHERE chat_id=? AND generation=? AND kind='roster' AND ended_at IS NULL",
  ).run(at, chatId, generation);
}

export function refineRosterEvent(
  db: Database,
  scope: MetricsScope,
  user: UserId,
  status: Change,
  at: number,
) {
  const change = status === 'present' ? 'joined' : status;
  return (
    db
      .prepare(
        `WITH matches AS (SELECT rowid AS id FROM participant_movements
    WHERE chat_id=@chatId AND generation=@generation AND user_id=@user AND exact=0
    AND change=CASE WHEN @change='joined' THEN 'joined' ELSE 'absent' END
    AND earliest<@at AND latest>=@at)
    UPDATE participant_movements SET change=@change,earliest=@at,latest=@at,exact=1
    WHERE rowid=(SELECT min(id) FROM matches HAVING count(*)=1)`,
      )
      .run({ chatId: scope.chatId, generation: scope.generation, user, change, at }).changes > 0
  );
}

export function recordRosterEvent(
  db: Database,
  scope: MetricsScope,
  user: UserId,
  status: Change,
  prior: string | undefined,
  at: number,
) {
  if (prior === 'present' && status === 'present') return;
  if (status !== 'present' && (prior === 'absent' || prior === 'left' || prior === 'removed'))
    return;
  db.prepare(
    `INSERT INTO participant_movements SELECT chat_id,generation,?,?,?, ?,1 FROM participant_activity_collection
    WHERE chat_id=? AND generation=? AND started_at<=?`,
  ).run(user, status === 'present' ? 'joined' : status, at, at, scope.chatId, scope.generation, at);
}

export function recordParticipantRequest(
  db: Database,
  scope: MetricsScope,
  messageId: number,
  at: number,
) {
  db.prepare(
    `INSERT OR IGNORE INTO participant_requests
    SELECT c.chat_id,c.generation,m.id,m.user_id,? FROM participant_activity_collection c
    JOIN personal_visible_messages m ON m.chat_id=c.chat_id AND m.id=?
    WHERE c.chat_id=? AND c.generation=? AND c.started_at<=? AND m.role='user' AND m.sender_bot=0
      AND m.purpose='conversation' AND NOT EXISTS(SELECT 1 FROM personal_deletions d WHERE d.chat_id=c.chat_id
      AND d.generation=c.generation AND d.user_id=m.user_id AND d.confirmed_at IS NOT NULL)`,
  ).run(at, messageId, scope.chatId, scope.generation, at);
}

export function participantForJob(db: Database, scope: MetricsScope, job: number) {
  return (
    (db
      .prepare(
        `SELECT r.user_id FROM queue_jobs j JOIN participant_requests r
    USING(chat_id,generation,message_id) WHERE j.chat_id=? AND j.generation=? AND j.id=?
    AND j.initiative_cause IS NULL AND coalesce(j.group_reply_assessment,'')<>'initiative'`,
      )
      .pluck()
      .get(scope.chatId, scope.generation, job) as string | undefined) ?? null
  );
}

export function eraseParticipantActivity(db: Database, scope: MetricsScope, user: UserId) {
  const args = [scope.chatId, scope.generation, user];
  for (const table of ['participant_history_receipts', 'participant_history_missing']) {
    db.prepare(
      `DELETE FROM ${table} WHERE chat_id=? AND generation=? AND message_id IN
      (SELECT id FROM messages WHERE chat_id=? AND user_id=?)`,
    ).run(scope.chatId, scope.generation, scope.chatId, user);
  }
  db.prepare(
    'UPDATE participant_movements SET user_id=? WHERE chat_id=? AND generation=? AND user_id=?',
  ).run(randomUUID(), ...args);
  db.prepare('DELETE FROM member_events WHERE chat_id=? AND generation=? AND user_id=?').run(
    ...args,
  );
  db.prepare('DELETE FROM participant_requests WHERE chat_id=? AND generation=? AND user_id=?').run(
    ...args,
  );
  db.prepare(
    'UPDATE chat_metrics_attempts SET participant_id=NULL WHERE chat_id=? AND generation=? AND participant_id=?',
  ).run(...args);
  db.prepare(
    'UPDATE chat_generator_tokens SET participant_id=NULL WHERE chat_id=? AND generation=? AND participant_id=?',
  ).run(...args);
}
