import type { ControlContext } from './cabinet-controls';
import type { Outcome } from '../storage/cabinet-control-requests';
import { controlHash, linkControlResult } from '../storage/cabinet-control-requests';
import { reminderLength, reminderTextLimit } from '../contracts/reminder-text';
import { GroupReminderRateLimit } from '../storage/group-reminder-store';
import { ReminderLimit, reminderStore } from '../storage/reminder-store';
import { preparingControl, type ControlChange } from '../contracts/cabinet-controls';
import { resolveReminderTime } from '../core/reminders/time';
export function drafts({ db, actor, scope, now }: ControlContext) {
  const rows = db
    .prepare(
      "SELECT id,text,draft FROM group_reminders WHERE chat_id=? AND generation=? AND author_id=? AND state='draft' AND personal_reply IS NULL AND expires_at>?",
    )
    .all(scope.chatId, scope.generation, actor, now) as {
    id: number;
    text: string;
    draft: string;
  }[];
  return rows.map(({ id, text, draft }) => ({ id, text, token: controlHash(draft) }));
}
export function localTime(at: string, timezone: string, originAt: number) {
  const match = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)$/.exec(at);
  if (!match) return;
  const [, year, month, day, h, m] = match;
  const result = resolveReminderTime({
    originAt,
    timezone,
    schedule: {
      kind: 'local',
      date: [day, month, year].join('.'),
      hour: Number(h),
      minute: Number(m),
    },
  });
  if (result.kind === 'scheduled' && result.dueAt > originAt) return result.dueAt;
}
export function schedule(ctx: ControlContext, q: ControlChange): Outcome {
  const { options, tx, actor, scope, now } = ctx;
  const a = q.action;
  if (
    a.kind !== 'reminder' ||
    (!preparingControl(q) && !q.ticket) ||
    !a.text.trim() ||
    !a.text.isWellFormed() ||
    a.text.includes('\0') ||
    !options.responseLimit
  )
    return 'invalid';
  if (reminderLength(a.text) > reminderTextLimit) return 'tooLong';
  const { timezone, mode } = tx.controlState();
  if (mode === 'silent') return 'silent';
  const dueAt = localTime(a.at, timezone, now);
  if (!dueAt) return 'invalidTime';
  if (ctx.massMention === undefined) return 'checkMention';
  if (!ctx.massMention) return 'noMention';
  const store = reminderStore(options.storage).group;
  const previous = a.draft ? store.draft(scope, actor, a.draft.id, now) : undefined;
  if (
    a.draft &&
    (!previous || !drafts(ctx).some((d) => d.id === a.draft?.id && d.token === a.draft.token))
  )
    return 'conflict';
  if (preparingControl(q)) return 'prepared';
  try {
    const result = store.save(
      scope,
      actor,
      'cabinet-' + q.requestId,
      now,
      { dueAt, text: a.text, timezone, confirmation: () => [] },
      now,
      options.responseLimit,
      previous,
    );
    if (result?.kind !== 'saved') return 'conflict';
    linkControlResult(ctx.db, q.requestId, { kind: 'reminder', id: String(result.id) });
    return 'done';
  } catch (error) {
    if (error instanceof ReminderLimit) return error.reason === 'length' ? 'tooLong' : 'quota';
    if (error instanceof GroupReminderRateLimit) return 'rateLimited';
    throw error;
  }
}
