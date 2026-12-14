import type { ConnectionScope, UserId } from '../contracts/index';
import type { RouteMetadata } from './queue-types';
export const noticeText = 'Сейчас не получилось ответить. Попробуйте позже.';
const responseTemplates = {
  empty: 'Ответ пришёл пустым. Попробуйте задать вопрос короче.',
  refused: 'Модель отказалась отвечать на эту просьбу.',
  incomplete: 'Ответ оборвался. Попробуйте разделить вопрос на части.',
  deadline_exceeded: 'Не успел закончить ответ. Попробуйте сократить запрос.',
  step_limit: 'Не хватило шагов, чтобы закончить работу. Уточните, что сделать в первую очередь.',
  attempt_limit: 'Несколько попыток получить ответ не удались. Попробуйте позже.',
  queue_full: 'Очередь заполнена. Попробуйте чуть позже.',
  tools_not_supported: 'Не удалось выполнить запрошенное действие. Попробуйте уточнить просьбу.',
  missing_system_prompt: 'Бот ещё не настроен. Обратитесь к администратору.',
  static_budget_too_small: 'Не хватило места для подготовки запроса. Обратитесь к администратору.',
};
export function isResponseNotice(kind: unknown): kind is keyof typeof responseTemplates {
  return typeof kind === 'string' && Object.hasOwn(responseTemplates, kind);
}
const templates = {
  ...responseTemplates,
  generic: noticeText,
  current_message_too_large: 'Сообщение слишком большое для ответа. Попробуйте сократить его.',
  photo_unavailable: 'Не удалось открыть эту картинку.',
  photo_multiple: 'Пришлите одну картинку, чтобы я мог ответить о ней.',
  photo_not_disclosed:
    'Чтобы я мог ответить по фото, нужно уведомление о передаче картинок в OpenCode Go.',
  mention_flood: 'Слишком много обращений подряд. Попробуйте чуть позже.',
  quota_exhausted: 'Сейчас слишком много запросов. Попробуй чуть позже.',
  context_limit: 'Для этих материалов не хватило места в контексте. Уточни, какие сообщения найти.',
  token_budget_exhausted: 'Бюджет токенов этой беседы исчерпан. Попробуйте позже.',
  rate_limit: 'Провайдер ограничил частоту запросов. Попробуйте позже.',
  llm_wait_timeout: 'Не дождался свободного места в очереди модели. Попробуйте позже.',
  llm_provider_paused: 'Связь с моделью временно приостановлена. Попробуйте позже.',
};
export type NoticeKind = keyof typeof templates;
export type RateLimitedNotice = 'quota_exhausted' | 'mention_flood' | 'token_budget_exhausted';

export function isPhotoNotice(
  kind: unknown,
): kind is 'photo_unavailable' | 'photo_multiple' | 'photo_not_disclosed' {
  return (
    kind === 'photo_unavailable' || kind === 'photo_multiple' || kind === 'photo_not_disclosed'
  );
}

export function isLlmAvailabilityNotice(
  kind: unknown,
): kind is 'rate_limit' | 'llm_wait_timeout' | 'llm_provider_paused' {
  return kind === 'rate_limit' || kind === 'llm_wait_timeout' || kind === 'llm_provider_paused';
}

export function isRateLimitedNotice(kind: NoticeKind | undefined): kind is RateLimitedNotice {
  return (
    kind === 'quota_exhausted' || kind === 'mention_flood' || kind === 'token_budget_exhausted'
  );
}
export function noticeTemplate(kind: NoticeKind): string {
  return templates[kind];
}
declare const permitBrand: unique symbol;
export interface NoticePermit {
  readonly [permitBrand]: true;
}
export interface NoticeReceipt {
  readonly messageId: string;
  readonly userId: UserId;
  readonly authorName: string;
  readonly timestamp: number;
}
export interface NoticeBackend {
  readonly sourceVisible: (scope: ConnectionScope, id: number) => boolean;
  reserve(
    scope: ConnectionScope,
    messageId: number,
    route: RouteMetadata,
    interval: number,
    now: number,
    kind?: NoticeKind,
    queueFull?: true,
  ): NoticePermit | null;
  confirm(
    scope: ConnectionScope,
    permit: NoticePermit,
    receipt: NoticeReceipt,
    text?: string,
    isCurrent?: () => boolean,
  ): void;
  recordAnswer(
    scope: ConnectionScope,
    receipt: NoticeReceipt,
    text: string,
    replyToMessageId?: string,
    isCurrent?: () => boolean,
    attachmentCount?: number,
  ): void;
  retarget(permit: NoticePermit): void;
  discard(permit: NoticePermit): void;
}
