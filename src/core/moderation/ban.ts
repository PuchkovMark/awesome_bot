import type { ConnectionScope, HumanMembership } from '../../contracts/index';
import type { Moderate } from '../../contracts/moderation';
import type { Storage } from '../../storage/types';
import { readChatControl } from '../../storage/chat-control-store';
import { lifecycleBackend } from '../../storage/lifecycle-store';
import { controlHash } from '../../storage/cabinet-control-requests';
import {
  restriction,
  restrictions,
  reserveAttempt,
  recordModeration,
  claimWarning,
  protectedUser,
  type Restriction,
} from '../../storage/chat-restrictions';
import {
  startResponse,
  finishResponse,
  responseSlotAvailable,
} from '../../storage/response-rate-store';
export interface Enforcement {
  storage: Storage;
  moderate: Moderate | undefined;
  current: (scope: ConnectionScope) => boolean;
  limit: number;
  clock: () => number;
  publish: (
    scope: ConnectionScope,
    text: string,
    current: () => boolean,
    signal: AbortSignal,
    muteRevision?: string,
  ) => Promise<boolean>;
}
export function currentRestriction(
  opts: Enforcement,
  scope: ConnectionScope,
  row: Restriction,
  signal: AbortSignal,
) {
  if (signal.aborted || !opts.current(scope)) return false;
  return lifecycleBackend(opts.storage).transaction(scope, (db) => {
    const active = restriction(db, scope, row.user, row.kind, opts.clock());
    return (
      active?.revision === row.revision &&
      active.joinedAt === row.joinedAt &&
      readChatControl(db, scope.chatId).enabled &&
      !protectedUser(db, scope, row.user)
    );
  });
}
export async function warn(
  opts: Enforcement,
  scope: ConnectionScope,
  row: Restriction,
  id: string,
  signal: AbortSignal,
) {
  const current = () => currentRestriction(opts, scope, row, signal);
  if (!current()) return;
  const life = lifecycleBackend(opts.storage);
  const key = 'moderation:' + id;
  const text = life.transaction(scope, (db) => {
    const now = opts.clock();
    if (!responseSlotAvailable(db, scope, opts.limit, now)) return;
    if (row.kind === 'mute' && !claimWarning(db, row.revision, now)) return;
    startResponse(db, scope, key, now);
    const who = 'Участник №' + row.user.split(':').at(-1);
    if (row.kind === 'mute') return who + ' пытался написать во время мута. Сообщение удалено.';
    const zone = readChatControl(db, scope.chatId).timezone;
    const term =
      row.until === null
        ? 'до ручного снятия'
        : 'до ' +
          new Intl.DateTimeFormat('ru', {
            dateStyle: 'short',
            timeStyle: 'short',
            timeZone: zone,
          }).format(row.until) +
          ' (' +
          zone +
          ')';
    return who + ' вернулся в беседу и снова исключён. Бан действует ' + term + '.';
  });
  if (!text) return;
  const delivery =
    row.kind === 'mute'
      ? opts.publish(scope, text, current, signal, row.revision)
      : opts.publish(scope, text, current, signal);
  const delivered = await delivery.catch(() => false);
  life.transaction(scope, (db) =>
    finishResponse(db, scope, key, delivered ? 'delivered' : 'unknown'),
  );
}
export function activeBans(opts: Enforcement, scope: ConnectionScope) {
  return (
    !!opts.moderate &&
    lifecycleBackend(opts.storage).transaction(
      scope,
      (db) =>
        readChatControl(db, scope.chatId).enabled &&
        restrictions(db, scope, opts.clock()).some((r) => r.kind === 'ban'),
    )
  );
}
export async function enforceBans(
  opts: Enforcement,
  scope: ConnectionScope,
  page: HumanMembership,
  signal: AbortSignal,
) {
  const { moderate } = opts;
  if (!page.complete || !moderate) return false;
  const life = lifecycleBackend(opts.storage);
  let changed = false;
  const bans = life.transaction(scope, (db) =>
    restrictions(db, scope, opts.clock()).filter((r) => r.kind === 'ban'),
  );
  for (const row of bans) {
    const member = page.members.find((m) => m.userId === row.user);
    const joinedAt = member?.joinedAt;
    if (
      !joinedAt ||
      member?.creator ||
      joinedAt < row.start ||
      joinedAt <= (row.joinedAt ?? 0) ||
      joinedAt > opts.clock()
    )
      continue;
    const id = controlHash([row.revision, joinedAt]);
    if (!currentRestriction(opts, scope, row, signal)) continue;
    const attempt = life.transaction(scope, (db) => {
      if (!reserveAttempt(db, row, id)) return;
      db.prepare("UPDATE chat_restrictions SET joined_at=?,outcome='pending' WHERE revision=?").run(
        joinedAt,
        row.revision,
      );
      return { ...row, joinedAt };
    });
    if (!attempt) continue;
    const current = () => currentRestriction(opts, scope, attempt, signal);
    const result = !member.kickable
      ? 'rejected'
      : await moderate(
          scope,
          { kind: 'kick', id, user: row.user, joinedAt },
          current,
          signal,
        ).catch(() => 'unknown' as const);
    if (!current()) continue;
    life.transaction(scope, (db) => recordModeration(db, row.revision, result));
    if (result === 'confirmed') {
      changed = true;
      await warn(opts, scope, attempt, id, signal);
    }
  }
  return changed;
}
