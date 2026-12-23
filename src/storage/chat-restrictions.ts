import { randomUUID } from 'node:crypto';
import type { Database } from 'better-sqlite3';
import type { ConnectionScope, UserId } from '../contracts/index';
import type { ModerationStatus } from '../contracts/moderation';
import { controlHash } from './cabinet-control-requests';
export interface Restriction {
  revision: string;
  user: UserId;
  kind: 'ban' | 'mute';
  start: number;
  until: number | null;
  outcome: ModerationStatus | 'pending';
  joinedAt: number | null;
}
const select = `SELECT revision,user_id AS user,kind,started_at AS start,expires_at AS until,outcome,joined_at AS joinedAt FROM chat_restrictions
WHERE chat_id=? AND generation=? AND started_at<=? AND (expires_at IS NULL OR expires_at>?)`;
export function restrictions(db: Database, scope: ConnectionScope, now: number) {
  return db.prepare(select).all(scope.chatId, scope.generation, now, now) as Restriction[];
}
export function restriction(
  db: Database,
  scope: ConnectionScope,
  user: UserId,
  kind: Restriction['kind'],
  now: number,
) {
  return db
    .prepare(select + ' AND user_id=? AND kind=?')
    .get(scope.chatId, scope.generation, now, now, user, kind) as Restriction | undefined;
}
export function addRestriction(
  db: Database,
  scope: ConnectionScope,
  user: UserId,
  kind: Restriction['kind'],
  now: number,
  until: number | null,
  joinedAt: number | null,
) {
  if (until !== null && until <= now) return;
  db.prepare(
    'DELETE FROM chat_restrictions WHERE chat_id=? AND generation=? AND user_id=? AND kind=? AND expires_at<=?',
  ).run(scope.chatId, scope.generation, user, kind, now);
  const revision = randomUUID();
  if (
    !db
      .prepare(
        `INSERT OR IGNORE INTO chat_restrictions(revision,chat_id,generation,user_id,kind,started_at,expires_at,joined_at,outcome) VALUES(?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        revision,
        scope.chatId,
        scope.generation,
        user,
        kind,
        now,
        until,
        joinedAt,
        kind === 'mute' ? 'confirmed' : 'pending',
      ).changes
  )
    return;
  return revision;
}
export function liftRestriction(
  db: Database,
  scope: ConnectionScope,
  revision: string,
  user: UserId,
) {
  return (
    db
      .prepare(
        'DELETE FROM chat_restrictions WHERE chat_id=? AND generation=? AND revision=? AND user_id=?',
      )
      .run(scope.chatId, scope.generation, revision, user).changes === 1
  );
}
export function reserveAttempt(db: Database, row: Restriction, event: string) {
  return (
    db
      .prepare('INSERT OR IGNORE INTO restriction_attempts VALUES(?,?)')
      .run(row.revision, controlHash(event)).changes === 1
  );
}
export function claimWarning(db: Database, revision: string, now: number) {
  return !!db
    .prepare(
      `UPDATE chat_restrictions SET last_warning=? WHERE revision=? AND (last_warning IS NULL OR last_warning<=?) AND (expires_at IS NULL OR expires_at>?)`,
    )
    .run(now, revision, now - 60000, now).changes;
}
export function recordModeration(db: Database, revision: string, status: ModerationStatus) {
  db.prepare('UPDATE chat_restrictions SET outcome=? WHERE revision=?').run(status, revision);
}
export function protectedUser(db: Database, scope: ConnectionScope, user: UserId) {
  return !!db
    .prepare(
      "SELECT 1 FROM bot_admin_grants WHERE chat_id=? AND user_id=? AND basis IN ('creator','inviter')",
    )
    .get(scope.chatId, user);
}
