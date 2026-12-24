import type { ActionPort, ChatChoice } from './actions';
import type { CapabilityContext, CapabilitySnapshot } from './capabilities';
import type { MessageDocumentPort } from './message-document';
import type { IncomingEvent, OutgoingMessage } from './events';
import type { ChatId, PlatformId, PlatformMessageId, Timestamp, UserId } from './identifiers';
import type { ConnectionScope } from './lifecycle';
import type { VoiceMessagePort } from './voice-message';
import type { MessagePhotoPort } from './message-image';

/** Пропуск пользователя означает недоступную проверку. Строка без даты означает отсутствие поля. */
export type ReadBirthdays = (
  scope: ConnectionScope,
  users: readonly UserId[],
  signal: AbortSignal,
) => Promise<ReadonlyMap<UserId, { day: number; month: number } | null>>;
export type EventHandler = (event: IncomingEvent) => Promise<void>;
/** Id отправленных частей в области чата. Ошибка отправки отклоняет Promise. */
export type SendResult = readonly [PlatformMessageId, ...PlatformMessageId[]];

/** Состояние части длительной публикации перед отправкой или сверкой квитанции. */
export interface PublicationPartState {
  readonly sendId: number;
  readonly attemptedAt: number | null;
  readonly receipt: string | null;
  attempted(): void;
  received(messageId: string): void;
}

export interface PublishedPart {
  readonly messageId: PlatformMessageId;
  readonly userId: UserId;
  readonly authorName: string;
  readonly text: string;
  readonly timestamp: Timestamp;
  readonly replyToMessageId?: PlatformMessageId;
  readonly documents?: {
    readonly references: readonly string[];
    readonly preferred?: string;
  };
}

export interface ParticipantMention {
  readonly user: UserId;
  readonly name: string;
}

export type ReplyRecipient =
  | {
      readonly kind: 'message';
      readonly id: number;
      readonly messageId: string;
      readonly user: UserId;
      readonly allowMention: boolean;
    }
  | { readonly kind: 'participant'; readonly user: UserId };

export interface HumanMember {
  readonly creator?: boolean;
  readonly kickable?: boolean;
  readonly joinedAt?: number;
  readonly userId: UserId;
  readonly role: 'member' | 'admin' | 'unknown';
}
export type HumanMembership =
  | { readonly complete: true; readonly people: number; readonly members: readonly HumanMember[] }
  | { readonly complete: false };

export interface ChannelAdapter {
  readonly personaReplies?: import('./persona-reply').PersonaReplies;
  readonly platform: PlatformId;
  readonly actions?: ActionPort;
  readonly planAuthor?: UserId;
  planCapability?(scope: ConnectionScope): 'edit' | 'static' | 'unavailable';
  onAction?(handler: (event: ChatChoice) => Promise<void>): void;
  capabilities(context: CapabilityContext): Promise<CapabilitySnapshot>;
  start(handler: EventHandler): Promise<void>;
  send(message: OutgoingMessage): Promise<SendResult>;
  sendTyping(chatId: ChatId): Promise<void>;
  getUserName(userId: UserId): Promise<string | null>;
  mentionedPeople?(text: string): readonly UserId[];
  humanMembership?(scope: ConnectionScope, signal: AbortSignal): Promise<HumanMembership>;
  readonly messagePhoto?: MessagePhotoPort;
  readonly messageDocument?: MessageDocumentPort;
  readonly voiceMessage?: VoiceMessagePort;
}
