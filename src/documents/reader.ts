import type { DocumentFile } from '../contracts/message-document';
import { maxDocumentBytes } from '../contracts/message-document';
import { workerLimits } from './worker-policy';
import { requestWorker } from './local-worker';

export interface DocumentPart {
  readonly location: string;
  readonly text: string;
}

export interface DocumentImage {
  readonly location: string;
  readonly mediaType: 'image/png' | 'image/jpeg';
  readonly base64: string;
}

export type DocumentRead =
  | {
      readonly kind: 'read';
      readonly parts: readonly DocumentPart[];
      readonly skipped: readonly string[];
      readonly images: readonly DocumentImage[];
    }
  | { readonly kind: 'unsupported' | 'unavailable' | 'invalid' | 'protected' | 'limit' };

const maxCharacters = 1_000_000;
const partCharacters = 700;

export function textDocument(file: DocumentFile): DocumentRead {
  if (!/\.(txt|md|markdown)$/iu.test(file.name)) return { kind: 'unsupported' };
  let value: string;
  try {
    const [first, second] = file.bytes;
    const utf16 =
      first === 255 && second === 254
        ? 'utf-16le'
        : first === 254 && second === 255
          ? 'utf-16be'
          : 'utf-8';
    value = new TextDecoder(utf16, { fatal: true }).decode(file.bytes);
  } catch {
    return { kind: 'invalid' };
  }
  if (Array.from(value).some((character) => character < ' ' && !'\t\r\n'.includes(character)))
    return { kind: 'invalid' };
  const parts: DocumentPart[] = [];
  const capped = value.slice(0, maxCharacters);
  let section = '';
  let text = '';
  function put() {
    if (text.trim()) parts.push({ location: section || 'Текст', text: text.trim() });
    text = '';
  }
  for (const line of capped.split(/\r\n|\r|\n/)) {
    const heading = /^#{1,6}\s+(.+)/u.exec(line)?.[1];
    if (heading) {
      put();
      section = heading.slice(0, 160);
    }
    if (text.length + line.length + 1 > partCharacters) put();
    let rest = line;
    while (rest.length > partCharacters) {
      let boundary = partCharacters;
      if (/^[\uDC00-\uDFFF]$/.test(rest[boundary] ?? '')) boundary--;
      text = rest.slice(0, boundary);
      put();
      rest = rest.slice(boundary);
    }
    text += rest + '\n';
  }
  put();
  return {
    kind: 'read',
    parts,
    skipped: value.length > capped.length ? ['Продолжение за пределом объёма чтения'] : [],
    images: [],
  };
}

export type DocumentReader = (file: DocumentFile, signal: AbortSignal) => Promise<DocumentRead>;

function decoded(bytes: Uint8Array): DocumentRead {
  const data = JSON.parse(Buffer.from(bytes).toString('utf8')) as DocumentRead;
  if (['unavailable', 'invalid', 'unsupported', 'protected', 'limit'].includes(data.kind))
    return data;
  if (
    data.kind !== 'read' ||
    !Array.isArray(data.parts) ||
    !Array.isArray(data.skipped) ||
    !Array.isArray(data.images) ||
    data.parts.length > 50_000 ||
    data.skipped.length > 5000 ||
    data.images.length > 24 ||
    !data.parts.every(
      (part) => typeof part.location === 'string' && typeof part.text === 'string',
    ) ||
    !data.skipped.every((part) => typeof part === 'string') ||
    !data.images.every(
      (part) =>
        typeof part.location === 'string' &&
        ['image/jpeg', 'image/png'].includes(part.mediaType) &&
        typeof part.base64 === 'string' &&
        part.base64.length <= 2_800_000,
    )
  )
    throw Error('invalid_document_result');
  return data;
}

export async function readDocument(file: DocumentFile, signal: AbortSignal): Promise<DocumentRead> {
  if (file.bytes.byteLength > maxDocumentBytes) return { kind: 'limit' };
  if (signal.aborted) return { kind: 'unavailable' };
  const bytes = Buffer.from(file.bytes.buffer, file.bytes.byteOffset, file.bytes.byteLength);
  const office =
    bytes.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04])) ||
    bytes.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) ||
    bytes.subarray(0, 5).toString('ascii') === '%PDF-';
  if (!office) return textDocument(file);
  const result = await requestWorker('read', '', bytes, {
    signal,
    timeMs: workerLimits.read.timeMs,
  });
  if (result.status !== 'ok')
    return {
      kind: result.status === 'limit' || result.status === 'timeout' ? 'limit' : 'unavailable',
    };
  try {
    return decoded(result.output);
  } catch {
    return { kind: 'invalid' };
  }
}
