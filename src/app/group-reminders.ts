import type { PollMaintenance } from '../core/chat-queue/maintenance';
import type { ConnectionScope, IncomingMessage, UserId } from '../contracts/index';
import type { createLifecycleService } from '../core/lifecycle/service';
import type { createVkChannel } from '../channels/index';
import { groupReminderText } from '../channels/vk/outbound-text';
import { reminderTaskText, reminderTimeSource } from '../core/reminders/model-intent';
import { formatReminderTime } from '../core/reminders/time';
import { reminderFields, reminderPrompt, reminderSourcesCurrent } from './reminders';
import { ReminderLimit, reminderGraceMs, reminderStore } from '../storage/reminder-store';
import { StorageError } from '../storage/errors';
import { GroupReminderRateLimit } from '../storage/group-reminder-store';
import { chatControlStore } from '../storage/chat-control-store';
import type { Storage } from '../storage/types';

export const unconfirmedGroupReminder =
  'Не удалось подтвердить сохранение общего напоминания. Проверьте расписание в кабинете.';

function groupCommand(event: IncomingMessage) {
  if (
    !event.isGroupChat ||
    event.isBot !== false ||
    event.hasOtherAddress ||
    event.hasForwarded ||
    event.attachments.length ||
    event.replyAddress === 'other' ||
    event.replyAddress === 'unknown'
  )
    return;
  const create = /^\/напомни(?:те)?\s+всем\s+([\s\S]+)$/iu.exec(event.text.trim());
  if (create) return { input: create[1], id: undefined };
  const found = /^\/уточни общее напоминание #?(\d+)\s+([\s\S]+)$/iu.exec(event.text.trim());
  if (found && Number.isSafeInteger(Number(found[1])))
    return { id: Number(found[1]), input: found[2]! };
}
export function createGroupReminderHandlers(options: {
  storage: Storage;
  channel: Pick<
    ReturnType<typeof createVkChannel>,
    'replyGroupControl' | 'massMentionsAllowed' | 'confirmGroupReminder' | 'sendGroupReminder'
  > &
    Partial<Pick<ReturnType<typeof createVkChannel>, 'checkReminderSource'>>;
  lifecycle: ReturnType<typeof createLifecycleService>;
  signal: AbortSignal;
  limit: number;
  authorized(scope: ConnectionScope, user: UserId): Promise<boolean>;
  personalAllowed?(scope: ConnectionScope, user: UserId): Promise<boolean>;
}) {
  const { channel, lifecycle, signal } = options;
  const store = reminderStore(options.storage).group;
  const controls = chatControlStore(options.storage);
  function active(scope: ConnectionScope) {
    if (signal.aborted || !lifecycle.isAdmissionCurrent(scope)) return false;
    const state = controls.read(scope);
    return state.enabled && state.mode !== 'silent';
  }
  return {
    recognize(event: IncomingMessage) {
      if (groupCommand(event))
        return { action: 'reminder.group', minimumRole: 'admin', replayRequest: true } as const;
    },
    async assign(
      scope: ConnectionScope,
      event: IncomingMessage,
      task: string,
      current: () => boolean,
    ) {
      if (event.chatId !== scope.chatId || !event.isGroupChat || event.isBot !== false) return;
      const isCurrent = () => current() && active(scope);
      const allow = async () =>
        isCurrent() && (await options.authorized(scope, event.userId)) && isCurrent();
      const guard = { signal, isCurrent, allow };
      const reply = (text: string) => channel.replyGroupControl(scope, text, guard);
      const command = groupCommand(event);
      const clarify = command?.id !== undefined ? command : undefined;
      if (!command && reminderTaskText(event.text, task) === undefined) return;
      if (!(await allow())) return;
      if (!(await channel.massMentionsAllowed(scope.chatId, { signal, isCurrent }))) {
        if (isCurrent())
          await reply('Не удалось подтвердить право сообщества упоминать всех в этой беседе.');
        return;
      }
      if (!(await allow())) return;
      const previous =
        clarify?.id !== undefined
          ? store.draft(scope, event.userId, clarify.id, Date.now())
          : undefined;
      if (clarify && !previous)
        return reply(
          'Не нашёл у вас такого черновика в этой беседе. Проверьте номер и срок уточнения — 15 минут.',
        );
      const fields = reminderFields(
        command?.input ?? reminderTimeSource(event.text),
        previous?.originAt ?? event.timestamp,
        controls.read(scope).timezone,
        previous,
        command ? undefined : task,
        'group',
      );
      let saved;
      try {
        saved = store.save(
          scope,
          event.userId,
          event.messageId,
          event.timestamp,
          fields,
          Date.now(),
          options.limit,
          previous,
        );
      } catch (error) {
        if (error instanceof GroupReminderRateLimit)
          await reply('Сейчас достигнут лимит сообщений беседы. Попробуйте позже.');
        else if (error instanceof ReminderLimit)
          await reply(
            error.reason === 'length'
              ? error.message
              : 'Сейчас новое напоминание поставить нельзя.',
          );
        else if (error instanceof StorageError && error.code === 'operation_failed')
          await reply(unconfirmedGroupReminder);
        else throw error;
        return;
      }
      if (saved?.kind !== 'saved' || !isCurrent()) return;
      if ('draft' in fields) {
        await reply(
          reminderPrompt({ id: saved.id, draft: fields.draft }, undefined)
            .replaceAll('уточни напоминание', 'уточни общее напоминание')
            .replace(/Можно ответить «[^»]*». /gu, ''),
        );
      } else
        await reply(
          'Напомню всей беседе ' +
            formatReminderTime(fields.dueAt, fields.timezone) +
            ' (' +
            fields.timezone +
            ').',
        );
    },
    async due(poll: PollMaintenance = (select) => select()) {
      const now = Date.now();
      const row = poll(() => store.next(now));
      if (!row) return false;
      let scope: ConnectionScope;
      try {
        scope = lifecycle.admissionScope(row.chat_id);
      } catch {
        // При запуске проверка подключения может ещё идти.
        if (row.due_at! + reminderGraceMs < now)
          store.finish(row, row.state === 'sending' ? 'unknown' : 'missed', now, row.state);
        return false;
      }
      const isCurrent = () => scope.generation === row.generation && active(scope);
      const personal = row.personal_reply
        ? { messageId: row.personal_reply, author: row.author_id, digest: row.request_digest ?? '' }
        : undefined;
      const allow = async () =>
        isCurrent() &&
        (personal
          ? !!row.request_digest && !!(await options.personalAllowed?.(scope, row.author_id))
          : await options.authorized(scope, row.author_id)) &&
        isCurrent();
      const text = personal ? 'Напоминаю вам. ' + row.text : row.text;
      const guard = { signal, isCurrent, allow };
      if (row.state === 'sending') {
        const confirmed =
          row.receipt &&
          isCurrent() &&
          (await channel.confirmGroupReminder(
            row.chat_id,
            personal ? text : groupReminderText(row.text),
            row.receipt,
            row.attempted_at!,
            { signal, isCurrent },
            personal,
            row.send_id,
            !personal ? row.text : undefined,
          ));
        store.finish(row, confirmed ? 'delivered' : 'unknown', now, 'sending');
        return true;
      }
      if (
        row.due_at! + reminderGraceMs < now ||
        !(await allow()) ||
        (personal &&
          !(await reminderSourcesCurrent(channel, scope, row.author_id, row.replies, {
            signal,
            isCurrent,
          })))
      ) {
        store.finish(
          row,
          now > row.due_at! + reminderGraceMs ? 'missed' : 'cancelled',
          now,
          'pending',
        );
        return true;
      }
      let started = false;
      let receipt = false;
      const attempt = personal ? row : store.claimWording(scope, row, Date.now(), options.limit);
      if (!attempt) return true;
      const deadline = row.due_at! + reminderGraceMs;
      const outcome = await channel.sendGroupReminder(
        scope,
        text,
        row.send_id,
        (id) => {
          store.receipt(row.id, id);
          receipt = true;
        },
        {
          ...guard,
          isCurrent: () => isCurrent() && (started || !!personal || Date.now() <= deadline),
          beforeSend: () => {
            if (started || !isCurrent()) return false;
            started = store.start(scope, attempt, Date.now(), options.limit);
            return started;
          },
        },
        personal,
      );
      if (!started) {
        const finished = Date.now();
        if (!personal && outcome === 'retry' && store.retryWording(attempt, finished)) return true;
        const missed =
          !personal && (outcome === 'missed' || outcome === 'retry' || finished > deadline);
        store.finish(attempt, missed ? 'missed' : 'cancelled', finished, 'pending');
      } else if (outcome === 'delivered' || !receipt)
        store.finish(
          attempt,
          outcome === 'delivered' ? 'delivered' : 'unknown',
          Date.now(),
          'sending',
        );
      return true;
    },
  };
}
