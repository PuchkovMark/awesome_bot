import type { MessageImage } from '../contracts/message-image';

export const maxImageRequestBytes = 4 * 1024 * 1024;

export function copyMessageImage(value: unknown): MessageImage | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { mediaType, base64 } = value as Partial<MessageImage>;
  if (
    (mediaType !== 'image/jpeg' && mediaType !== 'image/png' && mediaType !== 'image/webp') ||
    typeof base64 !== 'string' ||
    base64.length === 0 ||
    base64.length > maxImageRequestBytes ||
    base64.length % 4 !== 0 ||
    !/^[A-Za-z0-9+/]+={0,2}(?![\s\S])/u.test(base64)
  )
    return undefined;
  return Object.freeze({ mediaType, base64 });
}
