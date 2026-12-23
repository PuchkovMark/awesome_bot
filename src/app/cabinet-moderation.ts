import { linkControlResult } from '../storage/cabinet-control-requests';
import { preparingControl, type ControlChange } from '../contracts/cabinet-controls';
import type { Outcome } from '../storage/cabinet-control-requests';
import {
  addRestriction,
  liftRestriction,
  restriction,
  recordModeration,
  protectedUser,
} from '../storage/chat-restrictions';
import { forgetGreetingEntry } from '../storage/greeting-entry';
import { lifecycleBackend } from '../storage/lifecycle-store';
import type { ControlContext } from './cabinet-controls';
import { memberRights } from './cabinet-members';
import { localTime } from './cabinet-publications';

export function moderationChange(ctx: ControlContext, q: ControlChange): Outcome {
  const { options, db, scope, now, actor, roster } = ctx;
  const a = q.action,
    prepare = preparingControl(q);
  if (!prepare && !q.ticket) return 'invalid';
  if (a.kind === 'lift') {
    if (prepare) return 'prepared';
    return liftRestriction(db, scope, a.revision, a.user) ? 'done' : 'conflict';
  }
  if (a.kind !== 'ban' && a.kind !== 'kick' && a.kind !== 'mute') return 'invalid';
  const { user, kind, at } = a;
  const { moderate } = options;
  if (!moderate || !roster?.complete) return 'unavailable';
  const member = roster.members.find((m) => m.userId === user);
  if (
    !member ||
    member.creator ||
    (member.role === 'unknown' && !member.kickable) ||
    user === actor ||
    user === options.ownerId ||
    memberRights(ctx, user) !== 'none' ||
    protectedUser(db, scope, user)
  )
    return 'invalid';
  if (kind === 'kick' && at !== null) return 'invalid';
  const until = at === null ? null : localTime(at, ctx.tx.controlState().timezone, now);
  if (until === undefined) return 'invalid';
  const joined = member.joinedAt;
  if (!joined || joined > now || (kind === 'mute' ? !ctx.muteAllowed : !member.kickable))
    return 'unavailable';
  if (kind !== 'kick' && restriction(db, scope, user, kind, now)) return 'conflict';
  if (prepare) {
    db.prepare('INSERT INTO moderation_confirmations VALUES(?,?,?,?)').run(
      q.requestId,
      scope.chatId,
      scope.generation,
      joined,
    );
    return 'prepared';
  }
  if (
    !db
      .prepare(
        'DELETE FROM moderation_confirmations WHERE request_id=? AND chat_id=? AND generation=? AND joined_at=?',
      )
      .run(q.requestId, scope.chatId, scope.generation, joined).changes
  )
    return 'conflict';
  if (kind === 'mute') {
    const id = addRestriction(db, scope, user, kind, now, until, null);
    if (!id) return 'conflict';
    linkControlResult(db, q.requestId, { kind: 'restriction', id });
    return 'done';
  }
  const revision =
    kind === 'ban' ? addRestriction(db, scope, user, kind, now, until, joined) : undefined;
  if (kind === 'ban' && !revision) return 'conflict';
  if (revision) forgetGreetingEntry(db, scope, user);
  const life = lifecycleBackend(options.storage);
  ctx.dispatch(async (allow, signal) => {
    const current = () =>
      allow() &&
      life.transaction(scope, (d) => {
        if (
          protectedUser(d, scope, user) ||
          d
            .prepare('SELECT 1 FROM bot_admin_grants WHERE chat_id=? AND user_id=?')
            .get(scope.chatId, user)
        )
          return false;
        if (!revision) return true;
        const active = restriction(d, scope, user, 'ban', (options.clock ?? Date.now)());
        return active?.revision === revision && active.joinedAt === joined;
      });
    const outcome = await moderate(
      scope,
      { kind: 'kick', id: q.requestId, user, joinedAt: joined },
      current,
      signal,
    ).catch(() => 'unknown' as const);
    if (revision)
      life.transaction(scope, (d) => {
        const active = restriction(d, scope, user, 'ban', (options.clock ?? Date.now)());
        if (active?.revision === revision && active.joinedAt === joined)
          recordModeration(d, revision, outcome);
      });
    if (outcome === 'confirmed') return 'done';
    return revision ? (outcome === 'rejected' ? 'banFailed' : 'banUnknown') : outcome;
  });
  return 'working';
}
