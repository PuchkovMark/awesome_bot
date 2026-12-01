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

export type MessagePhotoPort = (
  scope: ConnectionScope,
  question: PhotoMessage,
  source: PhotoMessage,
  reference: string | undefined,
  guard: PhotoReadGuard,
) => Promise<MessagePhoto>;

export function copyMessageImage(value: unknown): MessageImage | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { mediaType, base64 } = value as Partial<MessageImage>;
  if (
    (mediaType !== 'image/jpeg' && mediaType !== 'image/png' && mediaType !== 'image/webp') ||
    typeof base64 !== 'string' ||
    base64.length === 0 ||
    base64.length > Math.ceil(maxMessageImageBytes / 3) * 4 ||
    base64.length % 4 !== 0 ||
    !/^[A-Za-z0-9+/]+={0,2}$/u.test(base64)
  )
    return undefined;
  const padding = base64.endsWith('==') ? 2 : Number(base64.endsWith('='));
  return (base64.length / 4) * 3 - padding <= maxMessageImageBytes
    ? Object.freeze({ mediaType, base64 })
    : undefined;
}
