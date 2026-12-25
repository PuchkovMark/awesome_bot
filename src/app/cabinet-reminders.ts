import type { CabinetResult, CabinetTarget } from '../contracts/cabinet-bot';
import type { CabinetReminder, ReminderQuery } from '../contracts/cabinet-reminders';
import type { UserId } from '../contracts/identifiers';
import { reminderStore } from '../storage/reminder-store';
import {
  activeCabinetChat,
  localChat,
  memberChats,
  personalReminderTarget,
} from '../storage/cabinet-participants';
import {
  ownerControl,
  preparingControl,
  type ControlChange,
  type ControlStatus,
} from '../contracts/cabinet-controls';
import { controlHash, controlRequest, type Outcome } from '../storage/cabinet-control-requests';
import { lifecycleBackend } from '../storage/lifecycle-store';
import type { cabinetOperations } from './cabinet-bot';
type Options = Parameters<typeof cabinetOperations>[0];
export function reminderAccess(
  options: Options,
  actor: UserId,
  view: ReminderQuery['view'],
  target?: CabinetTarget,
  write = false,
) {
  const { storage, group } = options;
  const owner = view === 'owner';
  if (
    owner &&
    (actor !== options.ownerId ||
      !options.authorization.checkInstallationOwner(
        actor,
        write ? 'cabinet.controls.manage' : 'service.chats.read',
      ).allowed)
  )
    return false;
  if (!target) return owner || memberChats(storage, actor, group).chats.length > 0;
  if (!group(target.chatId)) return false;
  return owner ? activeCabinetChat(storage, target) : !!localChat(storage, actor, target);
}
export function reminderRows(options: Options, actor: UserId, q: ReminderQuery, now: number) {
  const store = reminderStore(options.storage);
  const target = q.operation === 'group_reminders' ? q : undefined;
  const items: CabinetReminder[] = [];
  const groups = store.group.scheduled(actor, now, target);
  for (const row of groups) {
    const {
      id,
      chat_id: chatId,
      generation,
      text,
      author_id: author,
      state,
      timezone,
      due_at: dueAt,
    } = row;
    if (!target && !reminderAccess(options, actor, q.view, { chatId, generation })) continue;
    const kind = row.personal_reply === null ? 'group' : 'reply';
    items.push({
      kind,
      id,
      chatId,
      generation,
      author,
      mine: actor === author,
      title: row.title,
      name: null,
      state,
      text,
      dueAt,
      timezone,
      expiresAt: state === 'draft' ? row.expires_at : null,
      version: controlHash([
        actor,
        q.view,
        kind,
        id,
        chatId,
        generation,
        row.connectionRevision,
        author,
        state,
        text,
        dueAt,
        timezone,
        row.draft,
      ]),
    });
  }
  if (!target && !options.group(actor)) {
    const personal = personalReminderTarget(options.storage, actor);
    if (personal) {
      const scope = lifecycleBackend(options.storage).current(actor, true);
      const revision = lifecycleBackend(options.storage).revision(scope);
      for (const row of store.schedule({ scope, userId: actor }, now)) {
        const { id, text, dueAt, timezone } = row;
        const state = row.deliveryUnknown ? 'unknown' : row.deliveryStarted ? 'sending' : row.state;
        items.push({
          ...personal,
          kind: 'private',
          id,
          author: actor,
          mine: true,
          title: null,
          name: null,
          state,
          text: state === 'unknown' ? null : text,
          dueAt,
          timezone,
          expiresAt: state === 'draft' ? row.expiresAt : null,
          version: controlHash([
            actor,
            q.view,
            'private',
            personal,
            revision,
            id,
            state,
            text,
            dueAt,
            timezone,
            row.promptRevision,
          ]),
        });
      }
    }
  }
  const rank = (r: CabinetReminder) =>
    r.state === 'pending' ? 0 : r.state === 'sending' ? 1 : r.state === 'draft' ? 2 : 3;
  return items.sort(
    (a, b) =>
      rank(a) - rank(b) ||
      (a.dueAt ?? a.expiresAt ?? 0) - (b.dueAt ?? b.expiresAt ?? 0) ||
      a.id - b.id,
  );
}
export async function cabinetReminders(
  options: Options,
  actor: UserId,
  q: ReminderQuery,
  signal: AbortSignal | undefined,
): Promise<CabinetResult> {
  const allowed = () =>
    !signal?.aborted &&
    reminderAccess(options, actor, q.view, q.operation === 'group_reminders' ? q : undefined);
  if (!allowed()) return { ok: false, error: 'forbidden' };
  const read = () => reminderRows(options, actor, q, (options.clock ?? Date.now)());
  const initial = read();
  const authors = [...new Set(initial.filter((r) => !r.mine).map((r) => r.author))];
  const chats = [
    ...new Set(initial.filter((r) => r.kind !== 'private' && !r.title).map((r) => r.chatId)),
  ];
  const [names, titles] = await Promise.all([
    authors.length ? options.memberNames?.(authors).catch(() => undefined) : undefined,
    chats.length ? options.chatTitles?.(chats).catch(() => undefined) : undefined,
  ]);
  if (!allowed()) return { ok: false, error: 'forbidden' };
  const items = read();
  for (const item of items) {
    item.name = names?.get(item.author) ?? null;
    if (item.kind !== 'private') item.title ??= titles?.get(item.chatId) ?? null;
  }
  return { ok: true, value: { items } };
}

export function cancelReminder(
  options: Options,
  actor: UserId,
  q: ControlChange | ControlStatus,
  binding: string | undefined,
  signal: AbortSignal | undefined,
): CabinetResult {
  const { storage, execution } = options;
  const view = ownerControl(q.operation) ? 'owner' : 'local';
  const personal = q.chatId === actor && !options.group(q.chatId);
  const allowed = () =>
    !signal?.aborted &&
    (personal
      ? reminderAccess(options, actor, view, undefined, true) &&
        personalReminderTarget(storage, actor)?.generation === q.generation
      : reminderAccess(options, actor, view, q, true));
  if (!binding || !execution || !allowed()) return { ok: false, error: 'forbidden' };
  const life = lifecycleBackend(storage);
  const scope = life.current(q.chatId, true);
  return life.transaction(scope, (db): CabinetResult => {
    if (!allowed()) return { ok: false, error: 'forbidden' };
    execution.requireOwnership();
    const now = (options.clock ?? Date.now)();
    function decide(change: ControlChange): Outcome {
      const a = change.action;
      if (
        a.kind !== 'cancelReminder' ||
        (a.source === 'private') !== personal ||
        (!preparingControl(change) && !change.ticket)
      )
        return 'invalid';
      const query: ReminderQuery =
        a.source === 'group'
          ? { operation: 'group_reminders', chatId: q.chatId, generation: q.generation, view }
          : { operation: 'my_reminders', view };
      const item = reminderRows(options, actor, query, now).find(
        (row) =>
          row.kind === a.source &&
          row.id === a.id &&
          row.chatId === q.chatId &&
          row.generation === q.generation,
      );
      if (!item) return 'invalid';
      if (item.state === 'sending') return 'sending';
      if (item.state === 'unknown') return 'deliveryUnknown';
      if (item.state !== 'pending') return 'finished';
      if (item.version !== change.expected) return 'conflict';
      if (preparingControl(change)) return 'prepared';
      const store = reminderStore(storage);
      if (a.source === 'private') {
        const state = store.cancel({ scope, userId: actor }, a.id, now);
        if (state === 'sending') return 'sending';
        if (state === 'unknown') return 'deliveryUnknown';
        return state === 'cancelled' ? 'done' : 'finished';
      }
      const removed =
        a.source === 'reply'
          ? store.group.cancelLocal(scope, actor, a.id, now)
          : store.group.cancelBroadcast(scope, a.id, now);
      return removed ? 'done' : 'conflict';
    }
    const value = controlRequest(db, actor, binding, q, now, decide, decide);
    execution.requireOwnership();
    return { ok: true, value };
  });
}
