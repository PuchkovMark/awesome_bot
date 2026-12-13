import type { IncomingMessage } from '../../contracts/index';
import { asksForRecall, foreignReminderList, reminderIntent } from './model-intent';
import { reminderReplyValue, startsWithNamedReminderDate } from './time';

export type ReminderCommand =
  | { readonly kind: 'create'; readonly input: string }
  | { readonly kind: 'list' }
  | { readonly kind: 'private-list-info' }
  | { readonly kind: 'cancel-options' }
  | { readonly kind: 'cancel'; readonly id: number }
  | { readonly kind: 'clarify'; readonly id?: number; readonly input: string }
  | { readonly kind: 'retry-confirmation'; readonly id: number }
  | { readonly kind: 'check-confirmation'; readonly id: number }
  | { readonly kind: 'copy'; readonly id: number }
  | { readonly kind: 'timezone'; readonly input: string };

const botName = /^пен[её]к(?![\p{L}\p{N}_])\s*[,!:.—-]?\s*/iu;
const directedToGroup = /^(?:и\s+|нам(?:\s|$)|всем(?:\s|$))/iu;
const timeFirst = /^(?:через|в|сегодня|завтра|послезавтра|вечером|утром|дн[её]м|ночью)(?:\s|$)/iu;

export function parseReminderCommand(text: string, group: boolean): ReminderCommand | undefined {
  const own = text.trim().replace(botName, '');
  if (/^мои напоминания[.!?]?$/iu.test(own)) return { kind: 'list' };
  if (asksForRecall(own)) return;
  if (foreignReminderList(own) || (group && reminderIntent(own) === 'list'))
    return { kind: 'private-list-info' };
  const create = /^напомни(?:те)?\s+(?:(мне)\s+)?([\s\S]+)$/iu.exec(own);
  if (create) {
    const input = create[2]!.trim();
    if (!directedToGroup.test(input) && (create[1] || timeFirst.test(input))) {
      return { kind: 'create', input };
    }
  }
  if (group) return undefined;
  const copy = /^создать ещ[её] одно\s+#?(\d+)[.!]?$/iu.exec(own);
  if (copy && Number.isSafeInteger(Number(copy[1])) && Number(copy[1]) > 0)
    return { kind: 'copy', id: Number(copy[1]) };
  const recovery = /^(повтори подтверждение|проверь напоминание)\s+#?(\d+)[.!]?$/iu.exec(own);
  if (recovery) {
    const id = Number(recovery[2]);
    if (Number.isSafeInteger(id) && id > 0)
      return {
        kind: recovery[1]!.toLowerCase().startsWith('повтори')
          ? 'retry-confirmation'
          : 'check-confirmation',
        id,
      };
  }
  if (/^отмени(?:ть)? напоминание[.!]?$/iu.test(own)) return { kind: 'cancel-options' };
  const cancel = /^отмени(?:ть)? напоминание\s+#?(\d+)[.!]?$/iu.exec(own);
  if (cancel && Number.isSafeInteger(Number(cancel[1])))
    return { kind: 'cancel', id: Number(cancel[1]) };
  const clarify = /^уточни(?:ть)? напоминание\s+([\s\S]+)$/iu.exec(own);
  if (clarify) {
    const input = clarify[1]!;
    const numbered = /^(#?)(\d+)(?:\s+([\s\S]+)|$)/u.exec(input);
    if (!numbered || (!numbered[1] && startsWithNamedReminderDate(input)))
      return { kind: 'clarify', input };
    const id = Number(numbered[2]);
    if (Number.isSafeInteger(id) && id > 0)
      return { kind: 'clarify', id, input: numbered[3] ?? '' };
    return undefined;
  }
  const zone = /^\/пояс-напоминаний(?:\s+(.+))?$/iu.exec(own);
  if (zone) return { kind: 'timezone', input: zone[1] ?? '' };
  return undefined;
}

export function incomingReminderCommand(message: IncomingMessage) {
  const replyToOther = message.replyAddress === 'other';
  if (
    message.isBot !== false ||
    message.hasOtherAddress ||
    message.replyAddress === 'unknown' ||
    (replyToOther &&
      (!message.isGroupChat || message.isMentioned !== true || message.soleBotMention !== true)) ||
    (!message.isGroupChat && message.chatId !== message.userId) ||
    (message.isGroupChat &&
      !message.isMentioned &&
      !message.isReplyToBot &&
      !botName.test(message.text.trim()))
  ) {
    return undefined;
  }
  const command = parseReminderCommand(message.text, message.isGroupChat);
  return replyToOther && command?.kind !== 'create' ? undefined : command;
}

export interface ReminderReply {
  readonly value:
    | NonNullable<ReturnType<typeof reminderReplyValue>>
    | { readonly field: 'text'; readonly input: string };
  readonly expected: { readonly id: number; readonly revision: number } | null;
  readonly replyTo?: string;
}

export function privateReminderReply(message: IncomingMessage) {
  if (
    message.isBot !== false ||
    message.isGroupChat ||
    message.chatId !== message.userId ||
    message.hasOtherAddress ||
    message.hasForwarded ||
    message.attachments.length
  )
    return;
  const quoted =
    message.replyAddress !== undefined ||
    message.isReplyToBot ||
    message.replyToMessageId !== undefined ||
    message.unverifiedReplyToMessageId !== undefined;
  if (
    quoted &&
    !(message.replyAddress === 'bot' && message.isReplyToBot && message.replyToMessageId)
  )
    return;
  const value = reminderReplyValue(message.text);
  if (value) return value;
  if (quoted && message.text.trim()) return { field: 'text', input: message.text.trim() } as const;
}
