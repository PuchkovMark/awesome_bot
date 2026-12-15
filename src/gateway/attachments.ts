import type { ChatAction } from '../contracts/actions';
import { imageType, photoDimensions } from '../channels/vk/message-photo';
import { attachmentReference, documentName, vkCmid, vkRecord } from '../channels/vk/normalize';
import { randomUUID } from 'node:crypto';

import { VkRequestCancelled } from '../channels/vk/rate-limit';

const mediaPrefix = 'https://gateway.userapi.com/';
const maxBytes = 16 * 1024 * 1024;
const denied = () => {
  throw new VkRequestCancelled();
};
export function payload(value: unknown) {
  if (
    typeof value !== 'string' ||
    !value ||
    value.length > Math.ceil(maxBytes / 3) * 4 ||
    !/^[A-Za-z0-9+/]+={0,2}$/u.test(value)
  )
    return denied();
  const result = Buffer.from(value, 'base64');
  if (!result.length || result.length > maxBytes) return denied();
  return result;
}
function urlFor(value: string, upload: boolean) {
  const url = URL.parse(value);
  const domains = [
    'userapi.com',
    'vkuserphoto.ru',
    'vkuser.net',
    'vkuserdocs.ru',
    'vkuseraudio.net',
    'vkuseraudio.ru',
    'vk.ru',
    'vk.com',
  ];
  if (
    !url ||
    url.protocol !== 'https:' ||
    url.port ||
    url.username ||
    url.password ||
    !domains.some((host) => url.hostname === host || url.hostname.endsWith('.' + host)) ||
    (upload && !url.hostname.includes('.'))
  )
    return denied();
  return url;
}
async function limited(response: Response, signal: AbortSignal) {
  if (
    !response.ok ||
    !response.body ||
    response.redirected ||
    Number(response.headers.get('content-length')) > maxBytes
  ) {
    await response.body?.cancel();
    return denied();
  }
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for await (const part of response.body) {
    bytes += part.length;
    if (bytes > maxBytes || signal.aborted) return denied();
    chunks.push(part);
  }
  if (!bytes) return denied();
  return Buffer.concat(chunks);
}
interface Grant {
  generation: number | undefined;
  peer: number;
  source: number;
  url: string;
  expires: number;
  epoch: string | null;
  upload: boolean;
}
export function attachmentRelay(
  current: (grant: Grant) => boolean,
  request: typeof fetch = fetch,
  generation: (peer: number) => number | undefined = () => undefined,
) {
  const grants = new Map<string, Grant>();
  const saved = new Map<string, { file: string; grant: Grant; bytes: number }>();
  function grant(
    peer: number,
    epoch: string | null,
    value: string,
    source: number,
    upload: boolean,
  ) {
    const target = mediaPrefix + randomUUID();
    if (grants.size >= 1024) grants.delete(grants.keys().next().value!);
    grants.set(target, {
      peer,
      generation: generation(peer),
      source,
      epoch,
      url: value,
      upload,
      expires: Date.now() + 30000,
    });
    return target;
  }
  function redact(
    input: unknown,
    peer: number,
    epoch: string | null,
    source = 0,
    depth = 0,
  ): unknown {
    if (depth > 14) return null;
    if (Array.isArray(input)) return input.map((x) => redact(x, peer, epoch, source, depth + 1));
    const obj = vkRecord(input);
    if (!obj) return input;
    const cmid = Number(obj.conversation_message_id) || source;
    return Object.fromEntries(
      Object.entries(obj)
        .filter(
          ([key]) =>
            !['access_key', 'access_token', 'upload_key', 'api_key'].includes(key.toLowerCase()),
        )
        .map(([k, item]) => {
          if (
            typeof item === 'string' &&
            ['url', 'link_ogg', 'link_mp3', 'upload_url'].includes(k)
          ) {
            return [k, grant(peer, epoch, item, cmid, k === 'upload_url')];
          }
          return [k, redact(item, peer, epoch, cmid, depth + 1)];
        }),
    );
  }
  function verify(value: Grant | undefined): Grant {
    if (!value || value.expires < Date.now() || !current(value)) return denied();
    return value;
  }
  return {
    redact,
    takeUpload(id: string) {
      const value = saved.get(id);
      saved.delete(id);
      if (!value) return denied();
      return { peer: verify(value.grant).peer, file: value.file, bytes: value.bytes };
    },
    close() {
      grants.clear();
      saved.clear();
    },
    async consume(data: unknown, signal: AbortSignal) {
      const row = vkRecord(data);
      if (typeof row?.url !== 'string') return denied();
      const entry = verify(grants.get(row.url));
      grants.delete(row.url);
      let url = urlFor(entry.url, entry.upload);
      let body: FormData | undefined;
      let audioSize = 0;
      if (entry.upload) {
        const wave = payload(row.base64);
        audioSize = wave.length;
        if (
          audioSize <= 44 ||
          audioSize > 8 * 1024 * 1024 ||
          wave.toString('ascii', 0, 4) !== 'RIFF' ||
          wave.toString('ascii', 8, 16) !== 'WAVEfmt ' ||
          wave.readUInt32LE(4) !== audioSize - 8 ||
          wave.readUInt16LE(20) !== 1 ||
          wave.readUInt32LE(24) !== 24000
        )
          return denied();
        body = new FormData();
        body.set('file', new Blob([new Uint8Array(wave)], { type: 'audio/wav' }), 'voice.wav');
      } else if (row.base64 !== undefined) return denied();
      for (let pass = 0; pass <= 3; pass++) {
        verify(entry);
        const response = await request(url, {
          signal,
          redirect: 'manual',
          credentials: 'omit',
          ...(body && { method: 'POST', body }),
        });
        if (!body && response.status >= 300 && response.status < 400) {
          const next = response.headers.get('location');
          await response.body?.cancel();
          if (!next) return denied();
          url = urlFor(new URL(next, url).href, false);
          continue;
        }
        let bytes = await limited(response, signal);
        verify(entry);
        if (body) {
          const file = vkRecord(JSON.parse(bytes.toString()))?.file;
          if (typeof file !== 'string' || !file || file.length > 16384) return denied();
          const id = randomUUID();
          if (saved.size >= 64) saved.delete(saved.keys().next().value!);
          saved.set(id, { file, grant: entry, bytes: audioSize });
          bytes = Buffer.from(JSON.stringify({ file: id }));
        }
        return {
          base64: bytes.toString('base64'),
          type: response.headers.get('content-type') ?? 'application/octet-stream',
        };
      }
      return denied();
    },
  };
}

export function validDocument(name: string, bytes: Buffer) {
  if (
    !bytes.length ||
    bytes.length > 8 * 1024 * 1024 ||
    Array.from(name).some((c) => c < ' ' || '/\\'.includes(c))
  )
    return false;
  const ext = name.toLowerCase().split('.').pop();
  if (ext === 'pdf')
    return bytes.subarray(0, 5).toString() === '%PDF-' && bytes.subarray(-1024).includes('%%EOF');
  const markers: Record<string, string> = {
    pptx: 'ppt/presentation.xml',
    docx: 'word/document.xml',
    xlsx: 'xl/workbook.xml',
  };
  if (ext && Object.hasOwn(markers, ext))
    return (
      bytes.subarray(0, 4).equals(Buffer.from([80, 75, 3, 4])) &&
      bytes.includes('[Content_Types].xml') &&
      bytes.includes(markers[ext]!) &&
      bytes.includes(Buffer.from([80, 75, 5, 6]))
    );
  if (!['json', 'md', 'txt', 'csv'].includes(ext ?? '') || bytes.includes(0)) return false;
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    if (ext === 'json') JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

type PhotoFormat = 'thumbnail' | 'original_document';
type PhotoUpload = (
  format: PhotoFormat,
  mediaType: 'image/jpeg' | 'image/png',
  bytes: Buffer,
) => Promise<string | undefined>;
function photoCopy(object: Record<string, unknown>, format?: PhotoFormat) {
  const original = vkRecord(object.orig_photo);
  if (format !== 'thumbnail') return original;
  const copies = Array.isArray(object.sizes) ? object.sizes : [];
  let thumbnail: Record<string, unknown> | undefined;
  let pixels = 0;
  for (const candidate of copies) {
    const copy = vkRecord(candidate);
    const width = vkCmid(copy?.width),
      height = vkCmid(copy?.height);
    if (
      !width ||
      !height ||
      width > 512 ||
      height > 512 ||
      typeof copy?.url !== 'string' ||
      copy.url === original?.url ||
      width * height <= pixels
    )
      continue;
    if (
      vkCmid(original?.width) &&
      vkCmid(original?.height) &&
      width * height >= Number(original!.width) * Number(original!.height)
    )
      continue;
    thumbnail = copy;
    pixels = width * height;
  }
  return thumbnail;
}
export async function sourceReferences(
  sources: NonNullable<ChatAction['attachments']>,
  guard: { signal: AbortSignal; isCurrent(): boolean },
  source: (id: string) => Promise<Record<string, unknown>>,
  request: typeof fetch = fetch,
  upload?: PhotoUpload,
) {
  if (!sources.length || sources.length > 10) return denied();
  let size = 0;
  const refs: string[] = [];
  const seen = new Set<string>();
  const verify: (() => Promise<void>)[] = [];
  for (const entry of sources) {
    if (
      !guard.isCurrent() ||
      !vkRecord(entry) ||
      typeof entry.reference !== 'string' ||
      typeof entry.messageId !== 'string' ||
      Object.keys(entry).some(
        (k) => !['messageId', 'position', 'kind', 'reference', 'format'].includes(k),
      ) ||
      (entry.format !== undefined &&
        (entry.kind !== 'photo' || !['thumbnail', 'original_document'].includes(entry.format))) ||
      !['photo', 'video', 'doc'].includes(entry.kind) ||
      !vkCmid(entry.position)
    )
      return denied();
    const find = (row: Record<string, unknown>) => {
      const item = Array.isArray(row.attachments) && vkRecord(row.attachments[entry.position - 1]);
      const object = item && item.type === entry.kind && vkRecord(item[entry.kind]);
      if (
        !object ||
        typeof entry.reference !== 'string' ||
        attachmentReference(object) !== entry.reference ||
        object.is_private ||
        object.is_deleted ||
        object.deleted ||
        object.can_view === false ||
        object.can_view === 0
      )
        return denied();
      return object;
    };
    let ref = entry.kind + entry.reference.replace(':', '_');
    const key = ref + '/' + (entry.format ?? '');
    if (seen.has(key)) return denied();
    seen.add(key);
    const object = find(await source(entry.messageId));
    if (entry.kind !== 'video') {
      const original = entry.kind === 'photo' ? photoCopy(object, entry.format) : object;
      if (!original || typeof original.url !== 'string') return denied();
      const fingerprint = JSON.stringify([
        original.url,
        original.width,
        original.height,
        original.size,
        original.title,
        original.ext,
      ]);
      verify.push(async () => {
        const current = find(await source(entry.messageId));
        const selected = entry.kind === 'photo' ? photoCopy(current, entry.format) : current;
        if (
          !selected ||
          JSON.stringify([
            selected.url,
            selected.width,
            selected.height,
            selected.size,
            selected.title,
            selected.ext,
          ]) !== fingerprint
        )
          return denied();
      });
      const response = await request(urlFor(original.url, false), {
        redirect: 'error',
        credentials: 'omit',
        signal: guard.signal,
      });
      const bytes = await limited(response, guard.signal);
      size += bytes.length;
      if (!guard.isCurrent() || size > maxBytes) return denied();
      if (entry.kind === 'photo') {
        const type = imageType(bytes);
        if (bytes.length > 2 * 1024 * 1024 || !type) return denied();
        if (entry.format) {
          const dimensions = photoDimensions(bytes);
          if (
            !dimensions ||
            type === 'image/webp' ||
            original.width !== dimensions[0] ||
            original.height !== dimensions[1] ||
            !upload
          )
            return denied();
          await verify.at(-1)!();
          if (!guard.isCurrent()) return denied();
          const uploaded = await upload(entry.format, type, bytes);
          const expected = entry.format === 'thumbnail' ? 'photo' : 'doc';
          if (
            !guard.isCurrent() ||
            !uploaded ||
            !uploaded.startsWith(expected) ||
            !/^(?:photo|doc)-?[1-9]\d*_[1-9]\d*(?:_[A-Za-z0-9]+)?$/u.test(uploaded)
          )
            return denied();
          ref = uploaded;
        }
      } else {
        if (
          object.size !== bytes.length ||
          typeof object.title !== 'string' ||
          !validDocument(documentName(object), bytes)
        )
          return denied();
      }
    } else {
      if (object.can_view !== true && object.can_view !== 1) return denied();
      verify.push(async () => {
        const current = find(await source(entry.messageId));
        if (current.can_view !== true && current.can_view !== 1) return denied();
      });
    }
    if (refs.includes(ref)) return denied();
    refs.push(ref);
  }
  for (const check of verify) {
    if (!guard.isCurrent()) return denied();
    await check();
  }
  if (!guard.isCurrent()) return denied();
  return refs;
}
