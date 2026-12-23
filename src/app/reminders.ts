import type { PollMaintenance } from '../core/chat-queue/maintenance';
import { createHash } from 'node:crypto';
import { reminderSubject } from '../core/reminders/fields';
import type { ConnectionScope, IncomingMessage, UserId } from '../contracts/index';
import type { createLifecycleService } from '../core/index';
import type { createVkChannel } from '../channels/index';
import { GroupReminderRateLimit, type ReminderSource } from '../storage/group-reminder-store';
import { reminderTimeSource } from '../core/reminders/model-intent';
import {
  incomingReminderCommand,
  privateReminderReply,
  type ReminderReply,
} from '../core/reminders/commands';
import {
  extractReminderTime,
  formatReminderTime,
  reminderTimezone,
  reminderReplyValue,
  resolveReminderTime,
} from '../core/reminders/time';
import { chatControlStore } from '../storage/chat-control-store';
import { StorageError } from '../storage/errors';
import type { Storage } from '../storage/index';
import type { TrackPublication } from './control-publications';
import {
  ReminderLimit,
  reminderGraceMs,
  reminderStore,
  type ReminderDraft,
  type ReminderFields,
} from '../storage/reminder-store';

type Store = ReturnType<typeof reminderStore>;
type Reminder = ReturnType<Store['list']>[number];
type Lease = NonNullable<ReturnType<Store['claimDelivery']>>;
type Channel = ReturnType<typeof createVkChannel>;
type Lifecycle = ReturnType<typeof createLifecycleService>;

export async function reminderSourcesCurrent(
  channel: Partial<Pick<Channel, 'checkReminderSource'>>,
  scope: ConnectionScope,
  author: UserId,
  sources: readonly ReminderSource[],
  guard: { signal: AbortSignal; isCurrent: () => boolean },
) {
  if (!sources.length || !channel.checkReminderSource) return false;
  for (const { messageId, digest } of sources) {
    if (
      !digest ||
      !guard.isCurrent() ||
      !(await channel.checkReminderSource(scope.chatId, messageId, guard, author, digest))
    )
      return false;
  }
  return guard.isCurrent();
}

const missing = 'Напоминание не найдено.';
const closed = 'Чтобы получить напоминание, разрешите сообщения от сообщества и повторите просьбу.';
const recoveryHint = 'Проверить напоминание можно в личке по команде «/Мои напоминания».';
const display = {
  delivered: 'доставлено',
  cancelled: 'отменено',
  missed: 'срок пропущен',
  unknown: 'доставка не подтверждена',
  sending: 'отправка уже началась',
} as const;
const confirmationText = {
  delivered: 'Подтверждение доставлено.',
  failed: 'Подтверждение не доставлено.',
  unknown: 'Доставка подтверждения неизвестна.',
} as const;

function confirmationParts(text: string, dueAt: number, timezone: string, copyId?: number) {
  const copy = copyId === undefined ? '' : ` Копия #${copyId}.`;
  return [
    `Напомню вам в этой личке ${formatReminderTime(dueAt, timezone)} (${timezone}).${copy}\n${text}`,
  ];
}

// Согласие выдано только для этой просьбы. Принимаем лишь недостающее поле.
function groupClarification(value: string, draft: ReminderDraft) {
  if (draft.needs === 'text') return value;
  if (draft.needs === 'overlap') return /^(?:первый|второй)$/iu.test(value) ? value : undefined;
  const field = draft.needs === 'zone' ? 'zone' : 'time';
  const reply = reminderReplyValue(value);
  return reply?.field === field ? reply.input : undefined;
}

export function reminderFields(
  input: string,
  originAt: number,
  timezone?: string,
  edited?: Pick<Reminder, 'draft' | 'text'>,
  taskText?: string,
  audience: 'personal' | 'group' = 'personal',
) {
  const draft = edited?.draft;
  const forContent = draft?.needs === 'text';
  const timeInput = forContent ? '' : input.trim();
  const parsed = extractReminderTime(
    /^\d{1,2}:\d{2}(?:\s|$)/u.test(timeInput) ? 'в ' + timeInput : timeInput,
  );
  const choice = /^(?:первый|второй)$/iu.exec(timeInput)?.[0]?.toLowerCase();
  const suppliedZone = parsed.explicitTimezone ?? (reminderTimezone(timeInput) || undefined);
  const explicitTimezone = suppliedZone ?? draft?.explicitTimezone;
  const date = parsed.date ?? draft?.date;
  const found = parsed.schedule ?? draft?.schedule;
  const schedule = found?.kind === 'local' && date ? { ...found, date } : found;
  const chosenAt = forContent
    ? draft.chosenAt
    : choice && draft?.choices
      ? draft.choices[choice === 'первый' ? 0 : 1]
      : undefined;
  const resolved =
    chosenAt !== undefined && explicitTimezone
      ? { kind: 'scheduled' as const, dueAt: chosenAt, timezone: explicitTimezone }
      : resolveReminderTime({ originAt, schedule, explicitTimezone, timezone });
  const subject = forContent ? input.trim() : (edited?.text ?? taskText ?? parsed.content);
  const text = audience === 'personal' ? reminderSubject(subject) : subject;
  function clarify(
    needs: ReminderDraft['needs'],
    overrides: Partial<ReminderDraft> = {},
  ): ReminderFields {
    return { draft: { needs, date, schedule, explicitTimezone, ...overrides }, text };
  }
  if (parsed.ambiguous)
    return clarify('time', { schedule: undefined, timeExample: parsed.timeExample });
  if (resolved.kind === 'overlap')
    return clarify('overlap', { choices: resolved.choices, explicitTimezone: resolved.timezone });
  if (resolved.kind !== 'scheduled') return clarify(resolved.kind);
  if (resolved.dueAt <= Date.now())
    return clarify('time', { schedule: undefined, date: undefined });
  if (!text.trim())
    return clarify('text', { chosenAt: resolved.dueAt, explicitTimezone: resolved.timezone });
  const { dueAt, timezone: selected } = resolved;
  return {
    dueAt,
    timezone: selected,
    text,
    scheduleKey:
      schedule?.kind === 'relative'
        ? `relative:${schedule.minutes}`
        : `calendar:${dueAt}:${selected}`,
    confirmation: () => confirmationParts(text, dueAt, selected),
  };
}

export function reminderPrompt(
  item: Pick<Reminder, 'id' | 'draft'>,
  proposedZone: string | undefined,
) {
  const lead = `Для напоминания #${item.id} `;
  const command = `«/уточни напоминание #${item.id}`;
  switch (item.draft?.needs) {
    case 'zone':
      return (
        lead +
        `укажите часовой пояс. Можно ответить «Москва». Например, ${command} Europe/Moscow».\n` +
        (proposedZone ? `Часовой пояс беседы — ${proposedZone}. Можно выбрать его.` : '')
      ).trim();
    case 'overlap': {
      const choices = item.draft.choices!;
      return (
        lead +
        `выберите один из двух моментов. Отправьте ${command} первый» (${formatReminderTime(choices[0], 'UTC')} UTC) ` +
        `или ${command} второй» (${formatReminderTime(choices[1], 'UTC')} UTC).`
      );
    }
    case 'skipped':
      return (
        lead +
        `укажите другое время. Этот местный час пропущен при переводе часов. Например, ${command} 03:30».`
      );
    case 'text':
      return (
        lead +
        `укажите, о чём напомнить. Ответьте на это сообщение текстом поручения или укажите номер. Например, ${command} взять документы».`
      );
    case 'time':
      if (item.draft.timeExample)
        return (
          lead +
          `выберите один срок и укажите его полностью. Например, ${command} ${item.draft.timeExample}».`
        );
      if (item.draft.date && !item.draft.schedule)
        return (
          lead +
          `укажите точное время по выбранной дате. Можно ответить «В 13:00». Например, ${command} 18:00».`
        );
      return (
        lead +
        `укажите точное время в будущем. Можно ответить «завтра в 13:00». Например, ${command} завтра в 18:00».`
      );
    default:
      return missing;
  }
}

function dueLabel(item: Reminder) {
  if (item.dueAt !== null && item.timezone !== null)
    return `${formatReminderTime(item.dueAt, item.timezone)} (${item.timezone})`;
}

function summary(item: Reminder, now: number) {
  const prefix = `#${item.id}`;
  if (item.state === 'draft') return `${prefix} · ожидается уточнение`;
  const parts = [prefix];
  const due = dueLabel(item);
  if (due) parts.push(due);
  parts.push(
    item.state === 'pending'
      ? item.deliveryUnknown
        ? display.unknown
        : item.deliveryStarted
          ? display.sending
          : item.text!
      : display[item.state],
  );
  if (item.state === 'pending' && !item.deliveryStarted) {
    parts.push(confirmationText[item.confirmation]);
    const lines = [parts.join(' · ')];
    const action = confirmationAction(item);
    if (action) lines.push(action);
    if (item.dueAt! > now) lines.push('Копия на тот же срок.', `/Создать ещё одно #${item.id}`);
    return lines.join('\n');
  }
  return parts.join(' · ');
}

function confirmationAction(item: Reminder) {
  if (item.confirmation === 'failed') return `/Повтори подтверждение #${item.id}`;
  if (item.confirmation === 'unknown') return `/Проверь напоминание #${item.id}`;
}

function recoveryStatus(item: Reminder | undefined) {
  if (!item) return missing;
  if (item.state !== 'pending' || item.deliveryStarted) return summary(item, Date.now());
  return `Напоминание #${item.id} назначено на ${dueLabel(item)}. ${confirmationText[item.confirmation]}`;
}

export function createReminderHandlers(options: {
  readonly storage: Storage;
  readonly limit?: number;
  readonly channel: Pick<Channel, 'replyPrivateControl' | 'replyGroupControl'> &
    Partial<Pick<Channel, 'deliverGroupControl' | 'checkReminderSource'>> & {
      reminderDelivery(
        user: UserId,
      ): Pick<
        ReturnType<Channel['reminderDelivery']>,
        'canWrite' | 'publish' | 'confirm' | 'question'
      > &
        Partial<Pick<ReturnType<Channel['reminderDelivery']>, 'permission'>>;
    };
  readonly lifecycle: Lifecycle;
  readonly signal: AbortSignal;
  readonly track: TrackPublication;
  readonly privateLinked?: (id: string) => boolean;
}) {
  const { storage, channel, lifecycle, signal } = options;
  const store = reminderStore(storage);
  const controls = chatControlStore(storage);

  async function recipient(userId: UserId, isCurrent: () => boolean) {
    const endpoint = channel.reminderDelivery(userId);
    const access = endpoint.permission
      ? await endpoint.permission({ signal, isCurrent })
      : (await endpoint.canWrite({ signal, isCurrent }))
        ? 'allowed'
        : 'unknown';
    if (!isCurrent()) return;
    if (access === 'failed') return 'closed' as const;
    if (access !== 'allowed') return;
    try {
      return { userId, scope: lifecycle.admissionScope(userId) };
    } catch (error) {
      if (!(error instanceof StorageError) || error.code !== 'stale_scope') return undefined;
    }
    const verified = await lifecycle.verify(userId);
    return verified.scope && isCurrent()
      ? { userId, scope: lifecycle.admissionScope(userId) }
      : undefined;
  }

  async function deliver(lease: Lease, scope: ConnectionScope, originCurrent: () => boolean) {
    const endpoint = channel.reminderDelivery(scope.chatId);
    const isCurrent = () =>
      !signal.aborted &&
      scope.generation === lease.generation &&
      store.live(lease, Date.now()) &&
      originCurrent() &&
      lifecycle.isAdmissionCurrent(scope);
    for (;;) {
      const part = store.getPart(lease, Date.now());
      if (!part) return;
      const guard = { signal, isCurrent };
      let outcome;
      if (part.state === 'ready') {
        outcome = await endpoint.publish(
          part.text,
          part.send_id,
          (receipt) => store.receipt(lease, part, receipt),
          { ...guard, beforeSend: () => isCurrent() && store.beginPart(lease, part, Date.now()) },
          lease.stage === 'delivery'
            ? Math.min(lease.leaseUntil, lease.dueAt + reminderGraceMs + 1)
            : lease.leaseUntil,
        );
      } else if (
        part.receipt &&
        part.attempted_at !== null &&
        (await endpoint.confirm(part.text, part.receipt, part.attempted_at, guard, part.send_id))
      ) {
        outcome = 'delivered' as const;
      } else {
        outcome = 'unknown' as const;
      }
      if (!store.settle(lease, part, outcome, Date.now())) return outcome;
    }
  }

  function localReply(scope: ConnectionScope, message: IncomingMessage) {
    if (
      !message.isGroupChat ||
      message.isBot !== false ||
      message.hasForwarded ||
      message.hasOtherAddress ||
      message.attachments.length
    )
      return;
    const cancel = /^\/отмени напоминание здесь #?([1-9]\d{0,9})[.!]?$/iu.exec(message.text.trim());
    if (cancel) return { cancel: Number(cancel[1]) } as const;
    if (!message.isReplyToBot || message.replyAddress !== 'bot' || !message.replyToMessageId)
      return;
    const prompt = message.replyToMessageId;
    const row = store.group.destination(scope, message.userId, prompt, Date.now());
    return row && { ...row, prompt };
  }
  return Object.freeze({
    recognize(scope: ConnectionScope, message: IncomingMessage) {
      const local = localReply(scope, message);
      if (
        local &&
        !('cancel' in local) &&
        local.replies.length &&
        'draft' in local.fields &&
        local.fields.draft.needs === 'text'
      )
        return null;
      if (local)
        return { action: 'reminder.manage', minimumRole: 'member', replayRequest: false } as const;
      const command = incomingReminderCommand(message);
      if (!command) {
        const value = privateReminderReply(message);
        if (!value) return null;
        const expected = store.matchReply(
          { scope, userId: message.userId },
          { scope, messageId: message.messageId, originAt: message.timestamp },
          value.field,
          message.replyToMessageId,
          Date.now(),
        );
        if (expected === undefined) return null;
        return {
          action: 'reminder.manage',
          minimumRole: 'member',
          replayRequest: true,
          reminderReply: {
            value,
            expected,
            ...(message.replyToMessageId && { replyTo: message.replyToMessageId }),
          },
        } as const;
      }
      return {
        action: 'reminder.manage',
        minimumRole: 'member',
        replayRequest:
          command.kind === 'create' || command.kind === 'clarify' || command.kind === 'copy',
      } as const;
    },
    async execute(
      scope: ConnectionScope,
      event: IncomingMessage,
      current: () => boolean,
      replayOnly?: boolean,
      natural?: ReminderReply,
      model?: {
        readonly text: string;
        readonly cancelId?: number;
        readonly continueHere?: boolean;
        readonly track: TrackPublication;
      },
    ) {
      const track = model?.track ?? options.track;
      const command = model
        ? model.cancelId !== undefined
          ? ({ kind: 'cancel', id: model.cancelId } as const)
          : ({ kind: 'create', input: reminderTimeSource(event.text) } as const)
        : natural
          ? ({ kind: 'natural' } as const)
          : incomingReminderCommand(event);
      const local = (!model || model.continueHere !== undefined) && localReply(scope, event);
      if (
        model?.continueHere !== undefined &&
        (!local ||
          'cancel' in local ||
          !local.replies.length ||
          !('draft' in local.fields) ||
          local.fields.draft.needs !== 'text')
      )
        return;
      if (!command && !local) return;
      function isCurrent() {
        if (signal.aborted || !current()) return false;
        try {
          const state = controls.read(scope);
          return state.enabled && state.mode !== 'silent';
        } catch {
          return false;
        }
      }
      if (!isCurrent()) return;
      const guard = { signal, isCurrent, allow: async () => isCurrent() };
      const ask = async (origin: string, text: string) => {
        const receipt = await channel.deliverGroupControl?.(scope, text, guard);
        if (receipt && isCurrent())
          store.group.prompt(scope, origin, receipt.messageId, Date.now());
      };
      const groupReply = (text: string) => channel.replyGroupControl(scope, text, guard);
      if (local) {
        if (replayOnly) return;
        if ('cancel' in local) {
          const ok = store.group.cancelLocal(scope, event.userId, local.cancel, Date.now());
          return groupReply(
            ok
              ? 'Отменил напоминание в этой беседе.'
              : 'Не нашёл такого активного напоминания у вас в беседе.',
          );
        }
        const value = event.text.trim();
        const editing =
          local.replies.length && 'draft' in local.fields ? local.fields.draft : undefined;
        const input = editing
          ? editing.needs === 'text' && !model?.continueHere
            ? undefined
            : groupClarification(value, editing)
          : value;
        const cancel = () =>
          store.group.revise(scope, event.userId, local.prompt, undefined, Date.now());
        if (
          !input ||
          (!editing && !/^(да|согласен|согласна|напомни здесь|да,? здесь)[.!]?$/iu.test(value))
        ) {
          if (cancel()) await groupReply('Не буду назначать напоминание здесь.');
          return;
        }
        const replies = [
          ...local.replies,
          { messageId: event.messageId, digest: createHash('sha256').update(value).digest('hex') },
        ];
        if (
          !(await reminderSourcesCurrent(
            channel,
            scope,
            event.userId,
            [{ messageId: local.origin_event, digest: local.request_digest }, ...replies],
            { signal, isCurrent },
          ))
        ) {
          if (isCurrent() && cancel())
            await groupReply('Не удалось подтвердить исходную просьбу. Отправьте её заново.');
          return;
        }
        let fields = local.fields;
        if (editing && 'draft' in fields)
          fields = reminderFields(input, local.origin_at, controls.read(scope).timezone, fields);
        if ('draft' in fields) {
          if (
            !store.group.revise(
              scope,
              event.userId,
              local.prompt,
              { ...fields, replies },
              Date.now(),
            )
          )
            return;
          const prompts = {
            time: 'Когда напомнить?',
            skipped: 'Такого местного времени нет. Укажите другое.',
            text: 'О чём напомнить?',
            zone: 'В каком часовом поясе?',
            overlap: 'Время повторяется. Выберите первый или второй момент.',
          };
          await ask(
            local.origin_event,
            prompts[fields.draft.needs] +
              ' Ответьте на это сообщение. Напоминание увидят все в беседе.',
          );
          return;
        }
        if (fields.dueAt <= Date.now()) {
          if (cancel()) await groupReply('Время уже прошло. Укажите новый срок в новой просьбе.');
          return;
        }
        try {
          const saved = store.group.save(
            scope,
            event.userId,
            local.origin_event,
            local.origin_at,
            { ...fields, confirmation: () => [] },
            Date.now(),
            options.limit ?? 1,
            undefined,
            { prompt: local.prompt, digest: local.request_digest, replies },
          );
          if (saved?.kind === 'saved' && isCurrent())
            await groupReply(
              'Напомню вам здесь ' +
                formatReminderTime(fields.dueAt, fields.timezone) +
                ' (' +
                fields.timezone +
                '). Для отмены напишите «/отмени напоминание здесь #' +
                saved.id +
                '».',
            );
        } catch (error) {
          if (!(error instanceof ReminderLimit) && !(error instanceof GroupReminderRateLimit))
            throw error;
          if (cancel()) await groupReply('Достигнут лимит. Напоминание не назначено.');
        }
        return;
      }
      if (!command) return;
      const target = event.isGroupChat
        ? await recipient(event.userId, isCurrent)
        : (await channel.reminderDelivery(event.userId).canWrite({ signal, isCurrent }))
          ? { scope, userId: event.userId }
          : undefined;
      if (!isCurrent()) return;
      if (
        target === 'closed' &&
        command.kind === 'create' &&
        channel.deliverGroupControl &&
        !replayOnly
      ) {
        const digest = createHash('sha256').update(event.text.trim()).digest('hex');
        const fields = reminderFields(
          command.input,
          event.timestamp,
          controls.read(scope).timezone,
          undefined,
          model?.text,
        );
        try {
          if (
            store.group.offer(
              scope,
              event.userId,
              event.messageId,
              event.timestamp,
              digest,
              fields,
              Date.now(),
            )
          )
            await ask(
              event.messageId,
              'Личка закрыта. Напомнить вам здесь? Сообщение увидит вся беседа. Ответьте «да» на это сообщение в течение 15 минут. Для личного напоминания разрешите сообщения от сообщества и повторите просьбу.',
            );
        } catch (error) {
          if (!(error instanceof ReminderLimit)) throw error;
          await groupReply('Не удалось принять напоминание. Сократите просьбу.');
        }
        return;
      }
      if (!target || target === 'closed') {
        if (event.isGroupChat && !replayOnly)
          track(
            channel.replyGroupControl(
              scope,
              target === 'closed'
                ? closed
                : 'Не удалось проверить доступ к личке. Напоминание не назначено.',
              {
                signal,
                isCurrent,
                allow: async () => isCurrent(),
              },
            ),
          );
        return;
      }
      const recipientCurrent = () => isCurrent() && lifecycle.isAdmissionCurrent(target.scope);
      const privateGuard = {
        signal,
        isCurrent: recipientCurrent,
        allow: async () => recipientCurrent(),
      };
      const reply = (text: string) =>
        track(channel.replyPrivateControl(target.userId, text, privateGuard));
      const now = Date.now();
      if (command.kind === 'cancel-options') {
        const items = store.list(target, now, 'cancellable');
        const choices = items.map((item) => {
          const text = Array.from(
            item.text?.replace(/\s+/gu, ' ').trim() || 'поручение пока не указано',
          );
          const description = text.length > 120 ? text.slice(0, 120).join('') + '…' : text.join('');
          return (
            (dueLabel(item) ?? 'Черновик') +
            ' · ' +
            description +
            '\n/Отмени напоминание ' +
            item.id
          );
        });
        reply(choices.join('\n\n') || 'Сейчас нечего отменять.');
        return;
      }
      if (command.kind === 'list') {
        const items = store.list(target, now);
        reply(
          items.length
            ? items.map((item) => summary(item, now)).join('\n\n')
            : 'Напоминаний пока нет.',
        );
        return;
      }
      if (command.kind === 'retry-confirmation') {
        const lease = store.claimConfirmation(target, command.id, now, true);
        if (!lease) {
          reply(recoveryStatus(store.inspectConfirmation(target, command.id, now)?.item));
          return;
        }
        track(
          deliver(lease, target.scope, recipientCurrent).then((outcome) => {
            if (outcome !== 'delivered' && recipientCurrent())
              reply(
                recoveryStatus(store.inspectConfirmation(target, command.id, Date.now())?.item),
              );
          }),
        );
        return;
      }
      if (command.kind === 'check-confirmation') {
        const inspected = store.inspectConfirmation(target, command.id, now);
        if (!inspected?.parts.length) {
          reply(recoveryStatus(inspected?.item));
          return;
        }
        const id = command.id;
        const endpoint = channel.reminderDelivery(target.userId);
        track(
          (async () => {
            for (const part of inspected.parts) {
              if (!recipientCurrent()) return;
              const found = await endpoint.confirm(
                part.text,
                part.receipt,
                part.attempted_at,
                privateGuard,
                part.send_id,
              );
              if (!recipientCurrent()) return;
              if (found) store.confirmObservedPart(target, id, part, Date.now());
            }
            reply(recoveryStatus(store.inspectConfirmation(target, id, Date.now())?.item));
          })(),
        );
        return;
      }
      if (command.kind === 'cancel') {
        const state = store.cancel(target, command.id, now);
        reply(state === 'missing' ? missing : `#${command.id} · ${display[state]}`);
        return;
      }
      if (command.kind === 'timezone') {
        const zone = command.input ? reminderTimezone(command.input) : store.timezone(target);
        if (zone && command.input) store.timezone(target, zone);
        reply(
          zone
            ? `Ваш часовой пояс напоминаний — ${zone}.`
            : 'Укажите часовой пояс, например /пояс-напоминаний Europe/Moscow.',
        );
        return;
      }
      const origin = { scope, messageId: event.messageId, originAt: event.timestamp };
      try {
        let item: Reminder | null | undefined;
        if (command.kind === 'natural' && natural) {
          if (replayOnly) return;
          const zone = store.timezone(target);
          const result = store.applyReply(
            target,
            origin,
            natural,
            (selected) => reminderFields(natural.value.input, selected.originAt, zone, selected),
            Date.now,
          );
          if (!result) return;
          if (result.kind === 'choose') {
            const choices = result.items.map(
              ({ id, text }) =>
                '#' +
                id +
                ' · ' +
                (text.trim().replace(/\s+/gu, ' ').slice(0, 80) || 'поручение пока не указано'),
            );
            reply(
              'Какое напоминание уточнить? Ответьте на его вопрос или напишите «/Уточни напоминание #номер …».\n' +
                choices.join('\n'),
            );
            return;
          }
          item = result.item;
        } else if (replayOnly) {
          item = store.replay(target, origin, now);
          if (item?.state !== 'draft') return;
        } else if (command.kind === 'create') {
          const assignment = store.create(
            target,
            origin,
            reminderFields(
              command.input,
              event.timestamp,
              store.timezone(target),
              undefined,
              model?.text,
            ),
            now,
          );
          if (!assignment) return;
          if (assignment.kind === 'choose') {
            const candidates = assignment.items.map(({ id }) => `#${id}`).join(', ');
            reply(
              `С этой просьбой могут совпадать напоминания ${candidates}. Откройте «/Мои напоминания» и выберите нужное по номеру.`,
            );
            return;
          }
          item = assignment.item;
          if (assignment.kind === 'existing' && item.state !== 'draft') {
            const action =
              item.state === 'pending' && !item.deliveryStarted && confirmationAction(item);
            reply(recoveryStatus(item) + (action ? '\n' + action : ''));
            return;
          }
        } else if (command.kind === 'copy') {
          const copy = store.copy(target, origin, command.id, Date.now, confirmationParts);
          if (!copy) {
            reply(missing);
            return;
          }
          if (copy.kind === 'replayed') return;
          item = copy.item;
          if (copy.kind === 'unavailable') {
            const next = copy.deadlineReached
              ? '\nДля нового напоминания отправьте просьбу с новым сроком.'
              : '';
            reply(recoveryStatus(item) + next);
            return;
          }
        } else if (command.kind === 'clarify') {
          const candidates = store
            .list(target, now)
            .filter(({ id, state }) =>
              command.id === undefined ? state === 'draft' : id === command.id,
            );
          if (candidates.length > 1) {
            reply(`Укажите номер черновика: ${candidates.map(({ id }) => '#' + id).join(', ')}.`);
            return;
          }
          const [selected] = candidates;
          if (!selected) {
            reply(missing);
            return;
          }
          if (selected.state !== 'draft') {
            reply(`Напоминание #${selected.id} не ждёт уточнения.`);
            return;
          }
          if (
            selected.draft?.needs === 'text' &&
            (command.id === undefined || event.hasForwarded || event.attachments.length)
          ) {
            reply(
              'Укажите номер черновика и текст поручения отдельным сообщением. Например, «/Уточни напоминание #' +
                selected.id +
                ' взять документы».',
            );
            return;
          }
          item = command.input
            ? store.revise(
                target,
                origin,
                selected.id,
                reminderFields(command.input, selected.originAt, store.timezone(target), selected),
                now,
              )
            : selected;
        }
        if (!item || !isCurrent()) return;
        if (item.state === 'draft') {
          const proposed = event.isGroupChat ? controls.read(scope).timezone : undefined;
          const text = reminderPrompt(item, proposed);
          if (
            item.draft?.needs === 'time' ||
            item.draft?.needs === 'zone' ||
            item.draft?.needs === 'text' ||
            item.draft?.needs === 'skipped'
          ) {
            const id = item.id;
            const version = store.beginPrompt(
              target,
              id,
              item.promptRevision,
              Date.now(),
              replayOnly,
            );
            if (version !== undefined)
              track(
                channel.reminderDelivery(target.userId).question(text, privateGuard, (cmid) => {
                  if (recipientCurrent())
                    store.confirmPrompt(target, id, version, cmid, Date.now());
                }),
              );
          } else reply(text);
          return;
        }
        if (item.state === 'pending') {
          const lease = store.claimConfirmation(target, item.id, Date.now());
          if (lease)
            track(
              deliver(lease, target.scope, recipientCurrent).then(async (outcome) => {
                if (
                  event.isGroupChat &&
                  (outcome === 'failed' || outcome === 'unknown') &&
                  recipientCurrent() &&
                  store.claimRecoveryHint(target, origin, lease.id)
                )
                  await channel.replyGroupControl(scope, recoveryHint, {
                    signal,
                    isCurrent: recipientCurrent,
                    allow: async () => recipientCurrent(),
                  });
              }),
            );
        }
      } catch (error) {
        if (!(error instanceof ReminderLimit)) throw error;
        if (recipientCurrent()) reply(error.message);
      }
    },
    async due(poll: PollMaintenance = (select) => select()) {
      const lease = poll(() =>
        store.claimDelivery(Date.now(), (text, late) => [
          (late ? 'Напоминание с опозданием.\n' : 'Напоминание.\n') + text,
        ]),
      );
      if (!lease) return false;
      let scope: ConnectionScope;
      try {
        scope = lifecycle.admissionScope(lease.chatId);
      } catch {
        const part = store.getPart(lease, Date.now());
        if (part)
          store.settle(lease, part, part.state === 'ready' ? 'failed' : 'unknown', Date.now());
        return true;
      }
      await deliver(lease, scope, () => !options.privateLinked?.(scope.chatId));
      return true;
    },
  });
}
