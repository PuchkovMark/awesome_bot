import type { ControlContext } from './cabinet-controls';
import type { ControlState } from '../contracts/cabinet-controls';
import type { UserId } from '../contracts/index';
import type { Outcome } from '../storage/cabinet-control-requests';
export function memberRights({ tx, initialAdmins }: ControlContext, user: UserId) {
  if (tx.isRevoked(user)) return 'revoked';
  if (initialAdmins.includes(user)) return 'protected';
  const bases = tx.bases(user);
  return bases.some((b) => b !== 'explicit') ? 'protected' : bases.length ? 'explicit' : 'none';
}
function canChangeAssignment(
  ctx: ControlContext,
  user: UserId,
  role: ReturnType<typeof memberRights>,
  present: boolean,
) {
  return user !== ctx.actor && (role === 'explicit' || (role === 'none' && present));
}
export function people(ctx: ControlContext): ControlState['people'] {
  const { db, scope, roster, names } = ctx;
  const present = new Map(roster?.complete ? roster.members.map((p) => [p.userId, p]) : []);
  const known = db
    .prepare(
      `SELECT user_id FROM bot_admin_grants WHERE chat_id=? UNION SELECT user_id FROM chat_participants WHERE chat_id=? AND status='present'`,
    )
    .pluck()
    .all(scope.chatId, scope.chatId) as UserId[];
  const ids = new Set([...present.keys(), ...known]);
  return [...ids]
    .filter((user) => /^vk:[1-9]\d*$/.test(user))
    .map((user) => {
      const row = present.get(user);
      const role = row?.creator ? 'creator' : (row?.role ?? 'unknown');
      const bot = memberRights(ctx, user);
      const mutable =
        !!row &&
        (role !== 'unknown' || !!row.kickable) &&
        !!row.joinedAt &&
        user !== ctx.actor &&
        user !== ctx.options.ownerId &&
        bot === 'none' &&
        role !== 'creator';
      return {
        user,
        mutable,
        name: names?.get(user) ?? null,
        role,
        bot,
        present: !!row,
        canAssign: canChangeAssignment(ctx, user, bot, !!row),
        kickable: mutable && !!row?.kickable && !!row.joinedAt,
      };
    });
}
export function assignment(ctx: ControlContext, user: UserId, grant: boolean): Outcome {
  const { actor, tx, roster, now } = ctx;
  const role = memberRights(ctx, user);
  const present = !!roster?.complete && roster.members.some((p) => p.userId === user);
  if (!canChangeAssignment(ctx, user, role, present)) return 'invalid';
  if (grant) {
    if (role !== 'none') return 'invalid';
    ctx.ensureSettings();
    tx.grant({ userId: user, basis: 'explicit', grantedAt: now, grantedBy: actor });
  } else {
    if (role !== 'explicit') return 'invalid';
    tx.remove(user, false);
  }
  return 'done';
}
