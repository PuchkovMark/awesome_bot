import type { ChatId, PlatformMessageId, Timestamp, UserId } from './identifiers';
import type { VoiceTranscript } from './voice-message';

export type KnownBoolean = boolean | 'unknown';
export type NeutralText = string;

/** Сведения события. Сами по себе не означают, что открыли страницу или файл. */
export interface AttachmentDetails {
  readonly state: 'metadata' | 'text' | 'partial' | 'unavailable' | 'unsupported';
  readonly title?: string;
  readonly description?: string;
  readonly text?: string;
  readonly artist?: string;
  readonly question?: string;
  readonly options?: readonly string[];
  readonly durationSeconds?: number;
  readonly round?: true;
  readonly preview?: true;
}

export type AttachmentObservation = AttachmentDetails & {
  readonly position: number;
  readonly kind: string;
};
type AttachmentSource = Pick<IncomingMessage, 'messageId' | 'timestamp' | 'userId'> & {
  readonly attachmentCount?: number | null;
};
export type AttachmentDetailsLookup = (
  chat: ChatId,
  question: AttachmentSource,
  source: AttachmentSource,
  guard: { readonly signal: AbortSignal; isCurrent(): boolean },
) => Promise<readonly AttachmentObservation[] | undefined>;

/** Непрозрачная ссылка адаптера; без raw payload, токенов или обработки медиа. */
export interface Attachment {
  readonly kind: string;
  readonly details?: AttachmentDetails;
  readonly reference?: string;
  /** Только отображаемое имя, без пути или адреса загрузки. */
  readonly name?: string;
  readonly voiceTranscript?: VoiceTranscript;
  readonly voiceDurationSeconds?: number;
}

export interface IncomingMessage {
  readonly kind: 'message';
  readonly chatId: ChatId;
  readonly userId: UserId;
  readonly authorName: string;
  readonly isGroupChat: boolean;
  readonly isAdmin: KnownBoolean;
  readonly isBot: KnownBoolean;
  readonly text: NeutralText;
  /** Исходный текст для служебной обработки, если адаптер снял адресацию. */
  readonly literalText?: NeutralText;
  /** Шлюз уже проверил выбор помощника в общей личке владельца. */
  readonly assistantSelected?: true;
  readonly messageId: PlatformMessageId;
  readonly replyToMessageId?: PlatformMessageId;
  /** Автор проверенного сообщения, на которое пришёл прямой ответ. */
  readonly replyAuthorId?: UserId;
  /** Подтверждённое адаптером фото в сообщении, выбранном через «Ответить». */
  readonly replyHasPhoto?: true;
  readonly replyHasDocument?: true;
  readonly replyHasVoice?: true;
  /** Непроверенная ссылка позволяет отклонить действие, но не подтверждает ответ. */
  readonly unverifiedReplyToMessageId?: PlatformMessageId;
  readonly isReplyToBot: boolean;
  readonly replyAddress?: 'bot' | 'other' | 'unknown';
  /** Подсказка для выбора служебного маршрута. Сама по себе не подтверждает reply. */
  readonly botReplyText?: NeutralText;
  readonly soleBotMention?: boolean;
  readonly hasOtherAddress?: boolean;
  readonly hasForwarded?: boolean;
  /** В порядке выбора. null означает, что элемент нельзя связать с этой беседой. */
  readonly forwardedSources?: readonly ({
    messageId: PlatformMessageId;
    userId: UserId;
    timestamp: Timestamp;
  } | null)[];
  readonly isMentioned: boolean;
  readonly timestamp: Timestamp;
  readonly attachments: readonly Attachment[];
}

export type MembershipChange = 'joined' | 'invited' | 'left' | 'removed' | 'unknown';

export interface MembershipEvent {
  readonly kind: 'membership';
  readonly chatId: ChatId;
  readonly timestamp: Timestamp;
  readonly eventId?: string;
  readonly subjectId: UserId | null;
  readonly actorId: UserId | null;
  readonly change: MembershipChange;
}

export type IncomingEvent = IncomingMessage | MembershipEvent;

export interface OutgoingMessage {
  readonly chatId: ChatId;
  readonly text: NeutralText;
  readonly replyToMessageId?: PlatformMessageId;
}
