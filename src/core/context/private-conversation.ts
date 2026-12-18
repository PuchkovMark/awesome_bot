import type { IncomingMessage } from '../../contracts';

export const unverifiedOriginal =
  'Не могу подтвердить исходное сообщение. Выбери разговор через /контексты и повтори вопрос.';
export const conversationPageSize = 8;
export const maximumConversationTitle = 48;
export type ConversationCommand =
  | { readonly kind: 'new'; readonly title?: string }
  | { readonly kind: 'list'; readonly page: number }
  | { readonly kind: 'select' | 'delete'; readonly number: number }
  | { readonly kind: 'compress' }
  | { readonly kind: 'confirm'; readonly code: string }
  | { readonly kind: 'invalid'; readonly hint: string };

export type ConversationResult =
  | { readonly kind: 'opened'; readonly number: number; readonly title: string }
  | {
      readonly kind: 'list';
      readonly page: number;
      readonly more: boolean;
      readonly items: readonly {
        readonly number: number;
        readonly title: string;
        readonly activity: number;
        readonly active: number;
      }[];
    }
  | {
      readonly kind: 'confirm';
      readonly code: string;
      readonly number: number;
      readonly title: string;
      readonly messages: number;
      readonly reminders: number;
      readonly attachments: number;
    }
  | {
      readonly kind: 'deleted';
      readonly number: number;
      readonly opened?: number;
      readonly reminders: number;
    }
  | {
      readonly kind: 'compress';
      readonly number: number;
      readonly epoch: number;
      readonly id: number;
    }
  | { readonly kind: 'notice'; readonly text: string };

function positiveNumber(value: string) {
  return /^[1-9]\d{0,15}$/u.test(value) && Number.isSafeInteger(Number(value))
    ? Number(value)
    : undefined;
}

export function conversationCommand(message: IncomingMessage): ConversationCommand | undefined {
  if (
    message.isGroupChat ||
    message.chatId !== message.userId ||
    message.isBot !== false ||
    message.hasForwarded ||
    message.hasOtherAddress ||
    message.attachments.length ||
    message.replyAddress === 'unknown'
  )
    return;
  const literal = (message.literalText ?? message.text).trim().replace(/^пен[её]к\s*,\s*/iu, '');
  const match =
    /^\/(новый-контекст|контексты|контекст|сжать|удалить-контекст|подтвердить-удаление-контекста)(?:\s+([\s\S]*))?$/iu.exec(
      literal,
    );
  if (!match) return;
  const name = match[1]!.toLowerCase();
  const value = (match[2] ?? '').normalize('NFC').trim();
  const number = positiveNumber(value);
  switch (name) {
    case 'новый-контекст': {
      if (!value) return { kind: 'new' };
      if (
        Array.from(value).length > maximumConversationTitle ||
        /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value)
      )
        return {
          kind: 'invalid',
          hint: 'Укажи название в одну строку до ' + maximumConversationTitle + ' знаков.',
        };
      const title = value
        .replaceAll('[', '［')
        .replaceAll(']', '］')
        .replaceAll('@', '＠')
        .replaceAll('*', '＊')
        .replaceAll('|', '｜');
      return { kind: 'new', title };
    }
    case 'контексты':
      return number || !value
        ? { kind: 'list', page: number ?? 1 }
        : { kind: 'invalid', hint: 'Укажи номер страницы, например /контексты 2.' };
    case 'сжать':
      return value
        ? { kind: 'invalid', hint: 'Чтобы сжать открытый разговор, отправь /сжать.' }
        : { kind: 'compress' };
    case 'подтвердить-удаление-контекста':
      return { kind: 'confirm', code: /^[a-f\d]{12}$/iu.test(value) ? value.toLowerCase() : '' };
    default:
      return number
        ? { kind: name === 'контекст' ? 'select' : 'delete', number }
        : { kind: 'invalid', hint: 'Укажи номер разговора из списка /контексты.' };
  }
}

// Синтаксис ссылки ограничивает доступные аргументы. Намерение читать и
// поисковый фрагмент выбирает основная модель после получения реплики.
function* references(text: string) {
  const tokens =
    /«([^«»\r\n]{1,96})»|„([^„“”\r\n]{1,96})[“”]|“([^“”\r\n]{1,96})”|"([^"\r\n]{1,96})"|(?<![\p{L}\p{N}_])[№#][ \t]*([1-9]\d{0,15})(?![\p{L}\p{N}_])/gu;
  for (const match of text.matchAll(tokens)) {
    const title = (match[1] ?? match[2] ?? match[3] ?? match[4])?.trim();
    const number = match[5] ? positiveNumber(match[5]) : undefined;
    if (number || title) yield { token: match[0], start: match.index, number, title };
  }
}

export function directReference(message: IncomingMessage) {
  return (
    !message.isGroupChat &&
    message.chatId === message.userId &&
    message.isBot === false &&
    !message.hasForwarded &&
    !message.forwardedSources?.length &&
    !message.hasOtherAddress &&
    !message.isReplyToBot &&
    !message.replyToMessageId &&
    !message.unverifiedReplyToMessageId &&
    !message.replyAddress &&
    !message.attachments.length &&
    (message.literalText === undefined || message.literalText.includes(message.text)) &&
    !references(message.text).next().done
  );
}

export function selectedReference(text: string, reference: string, query: string) {
  if (!query || query !== query.trim()) return;
  for (const link of references(text)) {
    if (link.token !== reference) continue;
    if (
      text.slice(0, link.start).includes(query) ||
      text.slice(link.start + link.token.length).includes(query)
    )
      return link;
  }
}

export function requestedTitle(title: string) {
  return title
    .normalize('NFC')
    .toLowerCase()
    .replace(/ё/gu, 'е')
    .replace(/([а-я]{3,})[аеяуыею]$/u, '$1');
}
