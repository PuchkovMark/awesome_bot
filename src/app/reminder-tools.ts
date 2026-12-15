import type { ConnectionScope, IncomingMessage, UserId } from '../contracts/index';
import type { QueueHandlerInput } from '../core/chat-queue/types';
import { reminderNumber, reminderTaskText } from '../core/reminders/model-intent';
import type { ContextMessage } from '../storage/context-types';
import type { RuntimeTool } from '../tools/registry';
import type { reminderStore } from '../storage/reminder-store';

export interface ReminderToolPort {
  disclosed(work: QueueHandlerInput): boolean;
  disclosePrivate(
    work: QueueHandlerInput,
    list: boolean,
    current: () => boolean,
  ): Promise<(() => boolean) | undefined>;
  privateAvailable(userId: UserId, current: () => boolean, signal: AbortSignal): Promise<boolean>;
  allowed(scope: ConnectionScope, user: UserId, group: boolean): Promise<boolean>;
  assign(
    scope: ConnectionScope,
    event: IncomingMessage,
    group: boolean,
    task: string,
    current: () => boolean,
    cancelId?: number,
    continueHere?: boolean,
  ): Promise<void>;
  unassigned(
    scope: ConnectionScope,
    user: UserId,
    inGroup: boolean,
    everyone: boolean,
    current: () => boolean,
    signal: AbortSignal,
  ): Promise<void>;
  privateReply(
    user: UserId,
    text: string,
    current: () => boolean,
    signal: AbortSignal,
  ): Promise<void>;
  readonly store: ReturnType<typeof reminderStore>;
}

export function reminderToolSession(
  port: ReminderToolPort,
  work: QueueHandlerInput,
  message: ContextMessage,
  live: () => boolean,
) {
  const route = work.route;
  if (
    !route ||
    route.kind === 'initiative' ||
    work.voiceTranscript ||
    message.senderBot !== false ||
    message.role !== 'user' ||
    message.chatId !== work.scope.chatId ||
    (!route.isGroupChat && message.userId !== message.chatId)
  )
    return;

  const { scope } = work;
  const target = { scope, userId: message.userId };
  let disclosed: (() => boolean) | undefined;
  let assigned = false;
  let read = false;
  let attempted: string | undefined;
  const current = () =>
    !work.signal.aborted && work.isCurrent() && port.disclosed(work) && (disclosed?.() ?? true);
  const operations: RuntimeTool[] = [];
  async function allowed(name: string) {
    return (
      operations.some((t) => t.name === name) &&
      current() &&
      (await port.allowed(scope, message.userId, name === 'create_group_reminder')) &&
      current()
    );
  }
  async function privateCurrent(signal: AbortSignal) {
    return (
      !signal.aborted &&
      (await allowed('list_my_reminders')) &&
      (await port.privateAvailable(target.userId, current, signal)) &&
      !signal.aborted &&
      current()
    );
  }
  const denied = { text: '{"error":"tool_denied"}', outcome: 'denied' } as const;
  if (!route.isGroupChat) {
    const cursors = new Map<string, { dueAt: number; id: number }>();
    operations.push({
      name: 'list_my_reminders',
      access: 'read',
      description: 'Назначенные личные напоминания автора. Следующую страницу читай по next.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: { cursor: { type: 'string', maxLength: 32 } },
      },
      async execute(args) {
        if (!live() || !(await privateCurrent(work.signal)) || !live()) return denied;
        const after = typeof args.cursor === 'string' ? cursors.get(args.cursor) : undefined;
        if (args.cursor !== undefined && !after) return denied;
        attempted = 'list_my_reminders';
        if (!disclosed)
          disclosed = await port.disclosePrivate(work, true, () => current() && live());
        if (!disclosed || !current() || !live()) return denied;
        const get = () => port.store.personalPage(target, Date.now(), after);
        const rows = get();
        const [item, next] = rows;
        const points = item && Array.from(item.text);
        const result = item
          ? [
              {
                id: item.id,
                text: points!.slice(0, 500).join(''),
                ...(points!.length > 500 && { truncated: true }),
                dueAt: new Date(item.dueAt).toISOString(),
                timezone: item.timezone,
              },
            ]
          : [];
        const cursor = item && next ? String(item.id) : undefined;
        if (cursor && item) cursors.set(cursor, item);
        const snapshot = JSON.stringify(rows);
        read = true;
        return {
          text: JSON.stringify({ reminders: result, ...(cursor && { next: cursor }) }),
          current: () => current() && JSON.stringify(get()) === snapshot,
        };
      },
    });
  }
  const reply =
    route.isGroupChat && route.kind === 'reply' && message.replyToMessageId
      ? port.store.group.destination(scope, message.userId, message.replyToMessageId, Date.now())
      : undefined;
  const pendingTopic = !!(
    reply?.replies.length &&
    'draft' in reply.fields &&
    reply.fields.draft.needs === 'text'
  );
  const actions = route.isGroupChat
    ? pendingTopic
      ? ['create_reminder']
      : ['create_reminder', 'create_group_reminder']
    : ['create_reminder', 'cancel_reminder'];
  for (const name of actions) {
    const group = name === 'create_group_reminder';
    const cancel = name === 'cancel_reminder';
    operations.push({
      name,
      access: 'write',
      description: pendingTopic
        ? 'Ответ автора на запрос темы. true только для темы прежней просьбы. При отказе или смене адресата false.'
        : cancel
          ? 'Отменить своё личное напоминание. Нужен номер из текущей просьбы автора.'
          : (group ? 'Всем в беседе. ' : 'Автору в личку. ') +
            'text — дословная тема без срока либо пустая строка для уточнения.',
      parameters: pendingTopic
        ? {
            type: 'object',
            additionalProperties: false,
            required: ['continueHere'],
            properties: { continueHere: { type: 'boolean' } },
          }
        : cancel
          ? {
              type: 'object',
              additionalProperties: false,
              required: ['id'],
              properties: { id: { type: 'integer', minimum: 1 } },
            }
          : {
              type: 'object',
              additionalProperties: false,
              required: ['text'],
              properties: { text: { type: 'string' } },
            },
      async execute(args) {
        const id = cancel && typeof args.id === 'number' ? args.id : undefined;
        const continuation =
          pendingTopic && typeof args.continueHere === 'boolean' ? args.continueHere : undefined;
        if (pendingTopic && continuation === undefined) return denied;
        const text =
          cancel || pendingTopic
            ? ''
            : typeof args.text === 'string'
              ? reminderTaskText(message.text, args.text)
              : undefined;
        if (cancel && (id === undefined || !reminderNumber(message.text, id))) return denied;
        if (text === undefined || assigned || !live() || !(await allowed(name)) || !live())
          return denied;
        if (!route.isGroupChat && !disclosed) {
          disclosed = await port.disclosePrivate(work, false, () => current() && live());
          if (!disclosed || !current() || !live()) return denied;
        }
        const event: IncomingMessage = {
          ...message,
          kind: 'message',
          isGroupChat: route.isGroupChat,
          isBot: false,
          isAdmin: 'unknown',
          isMentioned: route.kind === 'mention',
          isReplyToBot: route.kind === 'reply',
          ...(pendingTopic && { replyAddress: 'bot' as const }),
          attachments: [],
        };
        await port.assign(scope, event, group, text, () => current() && live(), id, continuation);
        assigned = true;
        return { text: '{}', reminderHandled: true };
      },
    });
  }
  return {
    instruction: pendingTopic
      ? '\nИспользуй create_reminder для ответа на запрос темы личного напоминания в беседе.'
      : '\nНапоминания подтверждает сервис. Уточни неясного адресата.',
    operations,
    allowed,
    attempt(name: string) {
      if (actions.includes(name)) attempted = name;
    },
    verifyRead: (signal: AbortSignal) => (read ? privateCurrent(signal) : Promise.resolve(true)),
    async privateAnswer(text: string, stillCurrent: () => boolean) {
      if (assigned) return true;
      if (!attempted) return false;
      if (!read && attempted !== 'list_my_reminders') {
        if (stillCurrent() && current())
          await port.unassigned(
            scope,
            message.userId,
            route.isGroupChat,
            attempted === 'create_group_reminder',
            () => current() && stillCurrent(),
            work.signal,
          );
        return true;
      }
      if (!read) {
        const local = () => work.isCurrent() && !work.signal.aborted && stillCurrent();
        if (local())
          await port.privateReply(
            target.userId,
            'Личный список можно посмотреть командой «/мои напоминания».',
            local,
            work.signal,
          );
        return true;
      }
      if (stillCurrent() && (await privateCurrent(work.signal)) && stillCurrent())
        await port.privateReply(
          target.userId,
          text,
          () => current() && stillCurrent(),
          work.signal,
        );
      return true;
    },
  };
}
