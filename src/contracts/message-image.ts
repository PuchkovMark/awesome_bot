import type { ConnectionScope } from './lifecycle';
import type { PlatformMessageId, Timestamp, UserId } from './identifiers';

export interface MessageImage {
  readonly mediaType: 'image/jpeg' | 'image/png' | 'image/webp';
  readonly base64: string;
}

export const maxMessageImageBytes = 2 * 1024 * 1024;

/** Верхняя оценка DeepSeek V4.1 Flash после масштабирования изображения моделью. */
export const messageImageInputTokens = 1024;

export interface PhotoMessage {
  readonly messageId: PlatformMessageId;
  readonly userId: UserId;
  readonly timestamp: Timestamp;
  readonly attachmentCount?: number | null;
}

export interface PhotoReadGuard {
  readonly signal: AbortSignal;
  readonly isCurrent: () => boolean;
}

export type MessagePhoto =
  | {
      readonly kind: 'found';
      readonly reference: string;
      download(): Promise<MessageImage | null>;
    }
  | {
      readonly kind: 'not_photo' | 'multiple_photos' | 'photo_unavailable' | 'question_unavailable';
    };

export type MessagePhotoPort<Scope extends Pick<ConnectionScope, 'chatId'> = ConnectionScope> = (
  scope: Scope,
  question: PhotoMessage,
  source: PhotoMessage,
  reference: string | undefined,
  guard: PhotoReadGuard,
) => Promise<MessagePhoto>;
