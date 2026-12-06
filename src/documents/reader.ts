import type { DocumentFile } from '../contracts/message-document';
import { maxDocumentBytes } from '../contracts/message-document';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';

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

const outputLimit = 12 * 1024 * 1024;
const imageName = 'awesome-bot-document-reader:112';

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

async function officeDocument(file: DocumentFile, signal: AbortSignal): Promise<DocumentRead> {
  if (signal.aborted) return { kind: 'unavailable' };
  const name = 'awesome-doc-' + randomUUID();
  return new Promise((resolve) => {
    const child = spawn(
      'docker',
      [
        'run',
        '--pull=never',
        '--rm',
        '-i',
        '--name',
        name,
        '--network',
        'none',
        '--read-only',
        '--cap-drop',
        'ALL',
        '--security-opt',
        'no-new-privileges',
        '--user',
        '65534:65534',
        '--memory',
        '256m',
        '--pids-limit',
        '64',
        '--cpus',
        '1',
        '--tmpfs',
        '/tmp:rw,noexec,nosuid,size=32m,mode=1777',
        imageName,
      ],
      { stdio: ['pipe', 'pipe', 'ignore'] },
    );
    let settled = false;
    let size = 0;
    const chunks: Buffer[] = [];
    function done(result: DocumentRead) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      resolve(result);
    }
    function stop(result: DocumentRead) {
      if (settled) return;
      child.kill();
      const cleanup = spawn('docker', ['rm', '-f', name], { stdio: 'ignore' });
      cleanup.on('error', () => {});
      cleanup.unref();
      done(result);
    }
    const abort = () => stop({ kind: 'unavailable' });
    const timer = setTimeout(() => stop({ kind: 'limit' }), 16000);
    signal.addEventListener('abort', abort, { once: true });
    child.on('error', () => done({ kind: 'unavailable' }));
    child.stdin.on('error', () => {});
    child.stdout.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > outputLimit) stop({ kind: 'limit' });
      else chunks.push(chunk);
    });
    child.on('close', (status) => {
      if (settled) return;
      if (status !== 0) return done({ kind: status === 137 ? 'limit' : 'unavailable' });
      try {
        done(decoded(Buffer.concat(chunks, size)));
      } catch {
        done({ kind: 'invalid' });
      }
    });
    if (signal.aborted) abort();
    else child.stdin.end(file.bytes);
  });
}

export const readDocument: DocumentReader = async (file, signal) => {
  if (file.bytes.byteLength > maxDocumentBytes) return { kind: 'limit' };
  if (signal.aborted) return { kind: 'unavailable' };
  const bytes = Buffer.from(file.bytes.buffer, file.bytes.byteOffset, file.bytes.byteLength);
  const office =
    bytes.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04])) ||
    bytes.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) ||
    bytes.subarray(0, 5).toString('ascii') === '%PDF-';
  if (office) return officeDocument(file, signal);
  return textDocument(file);
};
