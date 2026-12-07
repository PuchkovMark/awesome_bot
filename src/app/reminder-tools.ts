import type { ConnectionScope, IncomingMessage, UserId } from '../contracts/index';
import type { QueueHandlerInput } from '../core/chat-queue/types';
import {
  explicitReminderContent,
  reminderIntent,
  reminderTaskText,
} from '../core/reminders/model-intent';
import type { ContextMessage } from '../storage/context-types';
import type { RuntimeTool } from '../tools/registry';
import type { reminderStore } from '../storage/reminder-store';

export interface ReminderToolPort {
  disclosed(work: QueueHandlerInput, list: boolean): boolean;
  privateAvailable(userId: UserId, current: () => boolean, signal: AbortSignal): Promise<boolean>;
  allowed(scope: ConnectionScope, user: UserId, group: boolean): Promise<boolean>;
  assign(
    scope: ConnectionScope,
    event: IncomingMessage,
    group: boolean,
    task: string,
    current: () => boolean,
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
  const intent = reminderIntent(message.text);
  if (
    !intent ||
    (intent === 'group' && !route.isGroupChat) ||
    (intent === 'list' && route.isGroupChat)
  )
    return;
  const { scope } = work;
  const target = { scope, userId: message.userId };
  const current = () =>
    !work.signal.aborted && work.isCurrent() && port.disclosed(work, intent === 'list');
  const allowed = async () =>
    current() && (await port.allowed(scope, message.userId, intent === 'group')) && current();
  async function privateCurrent(signal: AbortSignal) {
    return (
      !signal.aborted &&
      (await allowed()) &&
      (await port.privateAvailable(target.userId, current, signal)) &&
      !signal.aborted &&
      current()
    );
  }
  const denied = { text: '{"error":"tool_denied"}', outcome: 'denied' } as const;
  const operations: RuntimeTool[] = [];
  const extracted = explicitReminderContent(message.text, intent);
  let assigned = false;
  let read = false;
  if (intent === 'list') {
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
        const get = () => port.store.personalPage(target, Date.now(), after);
        const rows = get();
        const [item, next] = rows;
        const points = item && Array.from(item.text);
        const result = item
          ? [
              {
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
  } else {
    const group = intent === 'group';
    operations.push({
      name: group ? 'create_group_reminder' : 'create_reminder',
      access: 'write',
      description:
        extracted !== undefined
          ? 'Назначить напоминание из исходной просьбы. Вызови напрямую с пустым объектом {}. Поручение, срок и адресата определит сервис.'
          : 'Отдельный завершающий вызов вне run_code. text — дословное поручение автора без времени и команды, пустая строка для уточнения. Срок вычислит сервис из исходной реплики.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        ...(extracted === undefined && { required: ['text'] }),
        properties: { text: { type: 'string' } },
      },
      async execute(args) {
        const text =
          extracted ??
          (typeof args.text === 'string' ? reminderTaskText(message.text, args.text) : undefined);
        if (text === undefined || !live() || !(await allowed()) || !live()) return denied;
        const event: IncomingMessage = {
          ...message,
          kind: 'message',
          isGroupChat: route.isGroupChat,
          isBot: false,
          isAdmin: 'unknown',
          isMentioned: route.kind === 'mention',
          isReplyToBot: route.kind === 'reply',
          attachments: [],
        };
        await port.assign(scope, event, group, text, () => current() && live());
        assigned = true;
        return { text: '{}', reminderHandled: true };
      },
    });
  }
  return {
    intent,
    instruction:
      intent === 'list'
        ? '\nДля личного списка найди list_my_reminders через find_tools и прочитай страницы через run_code. Если каталог пуст, сообщи о доступе к списку только через личную команду.'
        : '\nАвтор просит назначить напоминание. Найди ' +
          operations[0]!.name +
          ' через find_tools. Затем вызови эту функцию напрямую ' +
          (extracted === undefined
            ? 'с дословным поручением в text, без срока и команды.'
            : 'с пустыми аргументами {}. Сервис извлечёт тему из исходного сообщения.') +
          ' Только сервис подтверждает назначение.',
    operations,
    allowed,
    ...(intent === 'list' && {
      verifyRead: (signal: AbortSignal) => (read ? privateCurrent(signal) : Promise.resolve(true)),
    }),
    async privateAnswer(text: string, stillCurrent: () => boolean) {
      if (assigned) return true;
      if (!read && intent !== 'list') {
        if (stillCurrent() && current())
          await port.unassigned(
            scope,
            message.userId,
            route.isGroupChat,
            intent === 'group',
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
            'Личный список можно посмотреть командой «Мои напоминания».',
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
