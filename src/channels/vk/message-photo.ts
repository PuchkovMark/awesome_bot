import { maxMessageImageBytes, maxQuestionPhotos } from '../../contracts/message-image';
import type { MessageImage, MessagePhotoPort, PhotoMessage } from '../../contracts/message-image';
import type { VkApi } from './api';
import { vkAttachmentDenied, vkCmid, vkPhotoReference, vkRecord } from './normalize';
import { vkLocalId } from './outbound';
import { waitForVkRead } from './rate-limit';

const maxSide = 2048;
const lookupTimeoutMs = 1_500;
const downloadTimeoutMs = 4_000;
// У запасной копии остаётся до 1,5 секунды из общего срока скачивания.
const firstDownloadTimeoutMs = 2_500;

function withinSize(width: unknown, height: unknown): width is number {
  return (
    vkCmid(width) !== undefined &&
    vkCmid(height) !== undefined &&
    (width as number) <= maxSide &&
    (height as number) <= maxSide
  );
}

function cdnUrl(value: unknown): URL | undefined {
  if (typeof value !== 'string') return;
  try {
    const url = new URL(value);
    if (
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !url.port &&
      ['userapi.com', 'vkuserphoto.ru', 'vkuser.net'].some((domain) =>
        url.hostname.endsWith('.' + domain),
      )
    )
      return url;
  } catch {
    // Некорректная ссылка из ответа VK.
  }
}

function photoUrls(photo: Record<string, unknown>): readonly URL[] {
  const copies: { url: URL; pixels: number }[] = [];
  for (const value of [...(Array.isArray(photo.sizes) ? photo.sizes : []), photo.orig_photo]) {
    const size = vkRecord(value);
    const width = vkCmid(size?.width),
      height = vkCmid(size?.height);
    if (!width || !height || !withinSize(width, height)) continue;
    const url = cdnUrl(size?.url);
    if (!url) continue;
    copies.push({ url, pixels: width * height });
  }
  copies.sort((a, b) => b.pixels - a.pixels);
  return [...new Map(copies.map(({ url }) => [url.href, url])).values()].slice(0, 2);
}

function jpegSize(bytes: Buffer): readonly [number, number] | undefined {
  if (bytes.length < 12 || bytes.readUInt16BE(bytes.length - 2) !== 0xffd9) return;
  let offset = 2;
  while (offset + 4 < bytes.length && bytes[offset++] === 0xff) {
    while (bytes[offset] === 0xff) offset++;
    const marker = bytes[offset++];
    if (!marker || marker === 0xda || marker === 0xd9 || offset + 2 > bytes.length) return;
    const size = bytes.readUInt16BE(offset);
    if (size < 2 || offset + size > bytes.length) return;
    if ([0xc0, 0xc1, 0xc2].includes(marker) && size >= 8)
      return [bytes.readUInt16BE(offset + 5), bytes.readUInt16BE(offset + 3)];
    offset += size;
  }
}

const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export function imageType(bytes: Buffer): MessageImage['mediaType'] | undefined {
  if (bytes.length < 12) return;
  if (bytes.readUInt16BE(0) === 0xffd8) {
    const size = jpegSize(bytes);
    return size && withinSize(...size) ? 'image/jpeg' : undefined;
  }
  if (bytes.subarray(0, 8).equals(pngSignature)) {
    if (
      bytes.length >= 45 &&
      bytes.readUInt32BE(8) === 13 &&
      bytes.toString('ascii', 12, 16) === 'IHDR' &&
      bytes.toString('ascii', bytes.length - 8, bytes.length - 4) === 'IEND' &&
      withinSize(bytes.readUInt32BE(16), bytes.readUInt32BE(20))
    )
      return 'image/png';
    return;
  }
  if (
    bytes.length < 26 ||
    bytes.toString('ascii', 0, 4) !== 'RIFF' ||
    bytes.readUInt32LE(4) + 8 !== bytes.length ||
    bytes.toString('ascii', 8, 12) !== 'WEBP'
  )
    return;
  const chunk = bytes.toString('ascii', 12, 16);
  if (
    chunk === 'VP8X' &&
    bytes.length >= 30 &&
    withinSize(1 + bytes.readUIntLE(24, 3), 1 + bytes.readUIntLE(27, 3))
  )
    return 'image/webp';
  if (chunk === 'VP8L' && bytes[20] === 0x2f) {
    const size = bytes.readUInt32LE(21);
    if (withinSize(1 + (size & 0x3fff), 1 + ((size >>> 14) & 0x3fff))) return 'image/webp';
  }
  if (
    chunk === 'VP8 ' &&
    bytes.length >= 30 &&
    bytes.readUIntLE(23, 3) === 0x2a019d &&
    withinSize(bytes.readUInt16LE(26) & 0x3fff, bytes.readUInt16LE(28) & 0x3fff)
  )
    return 'image/webp';
}

export function photoDimensions(bytes: Buffer) {
  const kind = imageType(bytes);
  if (kind === 'image/jpeg') return jpegSize(bytes);
  if (kind === 'image/png') return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)] as const;
}

async function readImage(
  url: URL,
  signal: AbortSignal,
  fetch: typeof globalThis.fetch,
): Promise<MessageImage | null> {
  const response = await fetch(url, { signal, redirect: 'error', credentials: 'omit' });
  const reader = response.body?.getReader();
  if (!reader) return null;
  try {
    if (
      !response.ok ||
      response.redirected ||
      Number(response.headers.get('content-length')) > maxMessageImageBytes
    )
      return null;
    const chunks: Uint8Array[] = [];
    let bytesRead = 0;
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytesRead += chunk.value.byteLength;
      if (bytesRead > maxMessageImageBytes) return null;
      chunks.push(chunk.value);
    }
    const bytes = Buffer.concat(chunks, bytesRead);
    const mediaType = imageType(bytes);
    const declared = response.headers.get('content-type')?.split(';')[0]?.trim();
    if (
      !mediaType ||
      (declared && declared !== 'application/octet-stream' && declared !== mediaType)
    )
      return null;
    return { mediaType, base64: bytes.toString('base64') };
  } finally {
    void reader.cancel().catch(() => {});
  }
}

export function matchingVkMessage(items: unknown[], peer: number, source: PhotoMessage) {
  const matches = items
    .map(vkRecord)
    .filter(
      (row) => row?.peer_id === peer && String(row.conversation_message_id) === source.messageId,
    );
  const row = matches.length === 1 ? matches[0] : undefined;
  if (
    !row ||
    row.from_id !== vkLocalId(source.userId) ||
    row.date !== source.timestamp / 1000 ||
    row.action != null ||
    [row.is_deleted, row.deleted].some((flag) => flag != null && flag !== 0 && flag !== false)
  )
    return;
  return row;
}

export function vkMessagePhoto(
  api: Pick<VkApi, 'request'>,
  fetch: typeof globalThis.fetch = globalThis.fetch,
): MessagePhotoPort<{ chatId: import('../../contracts/index').ChatId }> {
  return async (scope, question, source, expected, guard) => {
    const current = () => !guard.signal.aborted && guard.isCurrent();
    const peer = vkLocalId(scope.chatId);
    const ids = [...new Set([question.messageId, source.messageId])];
    if (!peer || !ids.every((id) => vkCmid(Number(id)) && String(Number(id)) === id) || !current())
      return { kind: 'question_unavailable' };
    const signal = AbortSignal.any([guard.signal, AbortSignal.timeout(lookupTimeoutMs)]);
    let items: unknown[];
    try {
      const value = vkRecord(
        await waitForVkRead(
          api.request(
            'messages.getByConversationMessageId',
            { peer_id: peer, conversation_message_ids: ids.join(',') },
            { signal, isCurrent: current },
          ),
          signal,
        ),
      );
      if (!current()) return { kind: 'question_unavailable' };
      if (!Array.isArray(value?.items)) return { kind: 'photo_unavailable' };
      items = value.items;
    } catch {
      return { kind: current() ? 'photo_unavailable' : 'question_unavailable' };
    }
    const message = matchingVkMessage(items, peer, question);
    if (!message) return { kind: 'question_unavailable' };
    const parent = ids.length === 1 ? message : matchingVkMessage(items, peer, source);
    if (!parent) return { kind: 'photo_unavailable' };
    if (ids.length === 2) {
      const reply = vkRecord(message.reply_message);
      if (
        !reply ||
        reply.conversation_message_id !== parent.conversation_message_id ||
        reply.date !== parent.date ||
        (reply.from_id != null && reply.from_id !== parent.from_id) ||
        (reply.peer_id != null && reply.peer_id !== peer)
      )
        return { kind: 'photo_unavailable' };
    }
    if (!Array.isArray(parent.attachments)) return { kind: 'photo_unavailable' };
    const expectedAlbum = typeof expected === 'string' ? undefined : expected;
    if (
      (expected === undefined || expectedAlbum?.length === 0) &&
      source.attachmentCount != null &&
      parent.attachments.length !== source.attachmentCount
    )
      return { kind: 'photo_unavailable' };
    const photos = parent.attachments
      .map(vkRecord)
      .filter((row) => row?.type === 'photo')
      .map((row) => vkRecord(row?.photo));
    if (photos.length > maxQuestionPhotos) return { kind: 'multiple_photos' };
    if (!photos.length)
      return {
        kind:
          typeof expected === 'string' || expectedAlbum?.length ? 'photo_unavailable' : 'not_photo',
      };
    if (photos.length > 1 && !expectedAlbum)
      return { kind: expected ? 'photo_unavailable' : 'multiple_photos' };
    const references = photos.map((photo) => vkPhotoReference(photo) ?? null);
    if (
      expectedAlbum?.length &&
      (references.length !== expectedAlbum.length ||
        references.some((ref, index) => ref !== expectedAlbum[index]))
    )
      return { kind: 'photo_unavailable' };

    const download = async (urls: readonly URL[]) => {
      if (!current()) return null;
      const deadline = AbortSignal.any([guard.signal, AbortSignal.timeout(downloadTimeoutMs)]);
      for (const [index, url] of urls.entries()) {
        if (deadline.aborted || !current()) break;
        const signal =
          index === 0 && urls.length > 1
            ? AbortSignal.any([deadline, AbortSignal.timeout(firstDownloadTimeoutMs)])
            : deadline;
        try {
          const image = await waitForVkRead(readImage(url, signal, fetch), signal);
          if (image && current()) return image;
        } catch {
          // Следующая копия относится к тому же проверенному фото и делит общий срок.
        }
      }
      return null;
    };
    const copies = photos.map((photo) =>
      photo && !vkAttachmentDenied(photo) ? photoUrls(photo) : [],
    );
    if (photos.length === 1) {
      const reference = references[0];
      if (
        !reference ||
        !copies[0]?.length ||
        (typeof expected === 'string' && expected !== reference)
      )
        return { kind: 'photo_unavailable' };
      return { kind: 'found', reference, download: () => download(copies[0]!) };
    }
    return {
      kind: 'album',
      references,
      available: copies.map((urls) => urls.length > 0),
      async download() {
        // Номера сохраняются при повторах и отказах. Сетевые запросы делят срок обращения.
        const seen = new Map<string, Promise<MessageImage | null>>();
        return Promise.all(
          references.map((ref, index) => {
            if (!ref || !copies[index]?.length || !current()) return Promise.resolve(null);
            if (!seen.has(ref)) seen.set(ref, download(copies[index]!));
            return seen.get(ref)!;
          }),
        );
      },
    };
  };
}
