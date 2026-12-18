import type { ChatId, PlatformMessageId, Timestamp, UserId } from './identifiers';
import type { ConnectionScope } from './lifecycle';

export type ActionCapability =
  'buttons' | 'edit' | 'reaction' | 'sticker' | 'pin' | 'map' | 'mixedAttachments';

export interface ChatChoice {
  readonly chatId: ChatId;
  readonly generation: number;
  readonly userId: UserId;
  readonly messageId: PlatformMessageId;
  readonly purpose: 'poll' | 'card' | 'pin';
  /** Версия вариантов не меняется при обновлении счёта. */
  readonly version: number;
  /** Номер показанного варианта, начиная с единицы. */
  readonly index: number;
  readonly eventId: string;
  readonly sequence: number;
}

export interface ChatAction {
  /** Стабильный ключ одной попытки, одинаковый при сверке исхода. */
  readonly id: string;
  /** После сбоя разрешена только сверка уже начатой попытки. */
  readonly reconcileOnly?: boolean;
  readonly kind: 'publish' | 'edit' | 'react' | 'sticker' | 'pin' | 'unpin' | 'inspect';
  readonly purpose: ChatChoice['purpose'] | 'reply' | 'plan';
  readonly target?: PlatformMessageId;
  /** Ожидаемая редакция исходной публикации, начиная с единицы. */
  readonly version?: number;
  readonly text?: string;
  readonly userId?: UserId;
  readonly previous?: PlatformMessageId | null;
  /** Дайджесты текста видимых реплик для сверки цели и прежнего закрепа. */
  readonly targetHash?: string;
  readonly previousHash?: string;
  readonly choice?: {
    readonly version: number;
    readonly labels: readonly string[];
    readonly userId?: UserId;
    readonly expiresAt?: Timestamp;
  };
  /** Ноль снимает собственную реакцию. */
  readonly reaction?: number;
  readonly sticker?: number;
  readonly attachments?: readonly {
    readonly messageId: PlatformMessageId;
    /** Позиция в исходном сообщении, начиная с единицы. */
    readonly position: number;
    readonly kind: 'photo' | 'doc' | 'video';
    readonly reference: string;
    /** Только для фото. Запрошенный оригинал нельзя заменять уменьшенной копией. */
    readonly format?: 'thumbnail' | 'original_document';
  }[];
  readonly latitude?: number;
  readonly longitude?: number;
}

export interface ActionResult {
  readonly status: 'confirmed' | 'rejected' | 'unknown';
  readonly messageId?: PlatformMessageId;
  /** Время исходной публикации по подтверждению канала. */
  readonly timestamp?: Timestamp;
  readonly version?: number;
  readonly pinned?: PlatformMessageId | null;
  readonly targetHash?: string;
  readonly previousHash?: string;
  readonly canPin?: boolean;
  readonly admin?: boolean;
  readonly reactions?: number;
}

export interface ActionPort {
  perform(
    scope: ConnectionScope,
    request: ChatAction,
    allow: () => boolean | Promise<boolean>,
    signal?: AbortSignal,
  ): Promise<ActionResult>;
}
