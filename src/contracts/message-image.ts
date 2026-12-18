import type { ConnectionScope } from './lifecycle';
import type { PlatformMessageId, Timestamp, UserId } from './identifiers';

export interface MessageImage {
  readonly mediaType: 'image/jpeg' | 'image/png' | 'image/webp';
  readonly base64: string;
}

export const maxQuestionPhotos = 9;
export const maxMessageImageBytes = 2 * 1024 * 1024;

/** Верхняя оценка DeepSeek V4.1 Flash после масштабирования изображения моделью. */
export const messageImageInputTokens = 1024;

/** Пустая позиция не переносит номер следующего кадра. */
export type MessageImages = readonly (MessageImage | null)[];
export interface QuestionImages {
  readonly image?: MessageImage;
  readonly images?: MessageImages;
}

export function questionImageTokens({ image, images }: QuestionImages) {
  // У каждой позиции альбома есть короткая подпись, в том числе у пропуска.
  return images
    ? images.filter(Boolean).length * messageImageInputTokens + 64 * images.length
    : image
      ? messageImageInputTokens
      : 0;
}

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

export type PhotoReferences = readonly (string | null)[];

export type MessagePhoto =
  | {
      readonly kind: 'album';
      readonly references: PhotoReferences;
      readonly available: readonly boolean[];
      download(): Promise<readonly (MessageImage | null)[]>;
    }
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
  reference: string | PhotoReferences | undefined,
  guard: PhotoReadGuard,
) => Promise<MessagePhoto>;
