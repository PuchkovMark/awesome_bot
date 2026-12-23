import type { ConnectionScope, UserId } from '../contracts/index';
import type { RouteMetadata } from './queue-types';
export const noticeText = 'Сейчас не получилось ответить. Попробуйте позже.';
// У принятой прямой просьбы и после отказа модели остаётся один итог.
// Его отправка в беседе занимает тот же слот, что и ответ.
const resourceTemplates = {
  error: 'Не удалось получить ответ модели. Попробуйте позже.',
  document_upload_failed: 'Не получилось загрузить файл в VK. Файл не отправлен.',
  mixed_tool_calls:
    'Не удалось выбрать одно действие. Я остановился и не выполнил действия из последнего шага. Уточните, что сделать в первую очередь.',
  empty: 'Ответ пришёл пустым. Попробуйте задать вопрос короче.',
  refused: 'Модель отказалась отвечать на эту просьбу.',
  incomplete: 'Ответ оборвался. Попробуйте разделить вопрос на части.',
  deadline_exceeded: 'Не успел обработать просьбу. Попробуйте ещё раз чуть позже.',
  step_limit:
    'Я остановился, чтобы не повторять те же действия без новых данных. Уточните, что ещё проверить.',
  attempt_limit: 'Несколько попыток получить ответ не удались. Попробуйте позже.',
  tools_not_supported: 'Не удалось выполнить запрошенное действие. Попробуйте уточнить просьбу.',
  static_budget_too_small: 'Не хватило места для подготовки запроса. Обратитесь к администратору.',
  current_message_too_large: 'Сообщение слишком большое для ответа. Попробуйте сократить его.',
  context_limit: 'Для этих материалов не хватило места в контексте. Уточни, какие сообщения найти.',
  rate_limit: 'Провайдер ограничил частоту запросов. Попробуйте позже.',
  llm_wait_timeout: 'Не дождался свободного места в очереди модели. Попробуйте позже.',
  llm_provider_paused: 'Связь с моделью временно приостановлена. Попробуйте позже.',
};
type ResourceNotice = keyof typeof resourceTemplates;
export function isResourceNotice(kind: unknown): kind is ResourceNotice {
  return typeof kind === 'string' && Object.hasOwn(resourceTemplates, kind);
}
const responseTemplates = {
  ...resourceTemplates,
  queue_full: 'Очередь заполнена. Попробуйте чуть позже.',
  missing_system_prompt: 'Бот ещё не настроен. Обратитесь к администратору.',
};
export function isResponseNotice(kind: unknown): kind is keyof typeof responseTemplates {
  return typeof kind === 'string' && Object.hasOwn(responseTemplates, kind);
}
const templates = {
  ...responseTemplates,
  generic: noticeText,
  photo_unavailable: 'Не удалось открыть эту картинку.',
  photo_multiple:
    'Могу рассмотреть до 9 фотографий за раз. Выбери от 1 до 9 снимков и пришли их одним сообщением.',
  photo_not_disclosed:
    'Чтобы я мог ответить по фото, нужно уведомление о передаче картинок в OpenCode Go.',
  mention_flood: 'Слишком много обращений подряд. Попробуйте чуть позже.',
  quota_exhausted: 'Сейчас слишком много запросов. Попробуй чуть позже.',
  token_budget_exhausted: 'Бюджет токенов этой беседы исчерпан. Попробуйте позже.',
};
export type NoticeKind = keyof typeof templates;
export type RateLimitedNotice =
  ResourceNotice | 'quota_exhausted' | 'mention_flood' | 'token_budget_exhausted';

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
    isResourceNotice(kind) ||
    kind === 'quota_exhausted' ||
    kind === 'mention_flood' ||
    kind === 'token_budget_exhausted'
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
    purpose?: 'conversation' | 'service_notice',
  ): void;
  retarget(permit: NoticePermit): void;
  discard(permit: NoticePermit): void;
}
