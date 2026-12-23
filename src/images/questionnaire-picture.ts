import type { MessageImage } from '../contracts/message-image';
import { maxMessageImageBytes } from '../contracts/message-image';

// Одна полностью декодированная фотография. Результат не переносит EXIF и адреса источника.
export async function prepareQuestionnairePicture(photo: MessageImage) {
  if (!photo.base64 || photo.base64.length > 4 * Math.ceil(maxMessageImageBytes / 3)) return;
  const input = Buffer.from(photo.base64, 'base64');
  if (input.length > maxMessageImageBytes || input.toString('base64') !== photo.base64) return;
  try {
    const { default: sharp } = await import('sharp');
    const pipeline = sharp(input, { limitInputPixels: 16000000, failOn: 'warning' });
    const meta = await pipeline.metadata();
    if (
      !['png', 'jpeg', 'webp'].includes(meta.format) ||
      'image/' + meta.format !== photo.mediaType ||
      (meta.pages ?? 1) !== 1
    )
      return;
    const bytes = await pipeline
      .rotate()
      .resize({ width: 1280, height: 1280, fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#fff' })
      .jpeg({ quality: 88 })
      .toBuffer();
    if (bytes.length <= maxMessageImageBytes) return bytes;
  } catch {
    return;
  }
}
