import {
  maxDocumentBytes,
  type DocumentFile,
  type DocumentOutput,
} from '../contracts/message-document';

import { conversionTimeoutMs, inputHeaderLimit, internalFileLimit } from './worker-policy';
import { requestWorker } from './local-worker';
export { conversionTimeoutMs } from './worker-policy';

export type ExchangeFormat = 'docx' | 'pdf';
export type OfficeFormat = ExchangeFormat | 'xlsx';
export type ConversionProblem =
  | 'invalid'
  | 'unsupported'
  | 'unavailable'
  | 'protected'
  | 'file_limit'
  | 'package_limit'
  | 'timeout'
  | 'cancelled'
  | 'quota_exhausted'
  | 'ambiguous';

export interface DocumentBlock {
  readonly id: number;
  readonly location: string;
  readonly text: string;
}

export interface DocumentEdit {
  readonly block: number;
  readonly before: string;
  readonly after: string;
}

export type ConversionRequest =
  | { readonly inspect: true }
  | { readonly formats: readonly ExchangeFormat[]; readonly edits?: readonly DocumentEdit[] };

export type ConversionResult =
  | {
      readonly kind: 'inspected';
      readonly file: DocumentFile;
      readonly blocks: readonly DocumentBlock[];
    }
  | {
      readonly kind: 'converted';
      readonly files: readonly DocumentOutput[];
      readonly errors: Readonly<Partial<Record<OfficeFormat, ConversionProblem>>>;
    }
  | { readonly kind: ConversionProblem };

export type DocumentConverter = (
  file: DocumentFile,
  request: ConversionRequest,
  controls: {
    readonly signal: AbortSignal;
    readonly timeMs: number;
    start(): boolean | 'quota_exhausted';
  },
) => Promise<ConversionResult>;

const names = { docx: 'document.docx', pdf: 'document.pdf', xlsx: 'document.xlsx' } as const;
const problems: readonly ConversionProblem[] = [
  'invalid',
  'unsupported',
  'unavailable',
  'protected',
  'file_limit',
  'package_limit',
  'timeout',
  'cancelled',
  'quota_exhausted',
  'ambiguous',
];

export function sourceDocumentFormat(name: string) {
  const suffix = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
  return name.includes('.') && (suffix === 'doc' || suffix === 'docx' || suffix === 'txt')
    ? suffix
    : undefined;
}

function unpack(result: Buffer): ConversionResult {
  const end = result.indexOf(10);
  if (end < 0) return { kind: 'invalid' };
  const header = JSON.parse(result.subarray(0, end).toString('utf8')) as {
    kind: string;
    lengths: number[];
    blocks?: DocumentBlock[];
    formats?: OfficeFormat[];
    errors?: Partial<Record<OfficeFormat, ConversionProblem>>;
  };
  if (problems.includes(header.kind as ConversionProblem))
    return { kind: header.kind as ConversionProblem };
  if (!Array.isArray(header.lengths) || header.lengths.length > 2) return { kind: 'invalid' };
  let offset = end + 1;
  const data: Buffer[] = [];
  for (const length of header.lengths) {
    if (
      !Number.isSafeInteger(length) ||
      length < 1 ||
      length > (header.kind === 'inspected' ? internalFileLimit : maxDocumentBytes) ||
      offset + length > result.length
    )
      return { kind: 'invalid' };
    data.push(result.subarray(offset, offset + length));
    offset += length;
  }
  if (offset !== result.length) return { kind: 'invalid' };
  if (
    header.kind === 'inspected' &&
    data.length === 1 &&
    Array.isArray(header.blocks) &&
    header.blocks.every(
      (item, i) =>
        item.id === i + 1 && typeof item.text === 'string' && typeof item.location === 'string',
    )
  )
    return {
      kind: 'inspected',
      file: { name: names.docx, bytes: data[0]! },
      blocks: header.blocks,
    };
  if (
    header.kind === 'converted' &&
    Array.isArray(header.formats) &&
    header.formats.length === data.length &&
    header.formats.every((format) => Object.hasOwn(names, format)) &&
    new Set(header.formats).size === data.length
  )
    return {
      kind: 'converted',
      files: header.formats.map((format, i) => ({ name: names[format], bytes: data[i]! })),
      errors: header.errors ?? {},
    };
  return { kind: 'invalid' };
}

function unpackConversion(result: Buffer, interruption?: ConversionProblem): ConversionResult {
  const end = result.indexOf(10);
  const header = end < 0 ? null : JSON.parse(result.subarray(0, end).toString('utf8'));
  if (header?.kind !== 'prepared_word')
    return interruption ? { kind: interruption } : unpack(result);
  const length: unknown = header.lengths?.[0];
  if (
    typeof length !== 'number' ||
    !Number.isSafeInteger(length) ||
    length <= 0 ||
    length > maxDocumentBytes ||
    end + 1 + length > result.length
  )
    return { kind: interruption ?? 'invalid' };
  const word = { name: names.docx, bytes: result.subarray(end + 1, end + 1 + length) };
  if (!interruption && end + 1 + length < result.length) {
    const rest = unpack(result.subarray(end + 1 + length));
    if (rest.kind === 'converted' && rest.files.every(({ name }) => name === names.pdf))
      return { ...rest, files: [word, ...rest.files] };
  }
  return { kind: 'converted', files: [word], errors: { pdf: interruption ?? 'unavailable' } };
}

function waitForTurn(previous: Promise<void>, signal: AbortSignal) {
  return new Promise<boolean>((resolve) => {
    if (signal.aborted) {
      resolve(false);
      return;
    }
    const cancel = () => resolve(false);
    signal.addEventListener('abort', cancel, { once: true });
    function finish(ok: boolean) {
      signal.removeEventListener('abort', cancel);
      resolve(ok && !signal.aborted);
    }
    previous.then(
      () => finish(true),
      () => finish(false),
    );
  });
}

export type OfficeCreator = (
  format: OfficeFormat,
  content: string,
  controls: Parameters<DocumentConverter>[2],
) => Promise<ConversionResult>;

export function createDocumentConverter() {
  let tail = Promise.resolve();
  async function run(
    header: string,
    bytes: Uint8Array,
    controls: Parameters<DocumentConverter>[2],
  ): Promise<ConversionResult> {
    const previous = tail;
    const turn = Promise.withResolvers<void>();
    tail = previous.then(() => turn.promise);
    try {
      if (!(await waitForTurn(previous, controls.signal))) return { kind: 'cancelled' };
      const timeMs = Math.min(conversionTimeoutMs, Math.floor(controls.timeMs));
      if (timeMs < 1) return { kind: 'timeout' };
      const result = await requestWorker('convert', header, bytes, {
        ...controls,
        timeMs,
      });
      if (result.status === 'cancelled' || result.status === 'quota_exhausted')
        return { kind: result.status };
      const reason =
        result.status === 'ok'
          ? undefined
          : result.status === 'limit'
            ? 'package_limit'
            : result.status;
      return unpackConversion(result.output, reason);
    } catch {
      return { kind: controls.signal.aborted ? 'cancelled' : 'unavailable' };
    } finally {
      turn.resolve();
    }
  }
  const convert: DocumentConverter = async (file, request, controls) => {
    const extension = sourceDocumentFormat(file.name);
    if (!extension) return { kind: 'unsupported' };
    const editedCopy = 'edits' in request && request.edits !== undefined && extension === 'docx';
    if (file.bytes.length > (editedCopy ? internalFileLimit : maxDocumentBytes))
      return { kind: 'file_limit' };
    if (!file.bytes.length) return { kind: 'invalid' };
    const header = JSON.stringify({ ...request, extension }) + '\n';
    if (Buffer.byteLength(header) > inputHeaderLimit) return { kind: 'package_limit' };
    return run(header, file.bytes, controls);
  };
  const create: OfficeCreator = (format, content, controls) => {
    if (Buffer.byteLength(content) > maxDocumentBytes)
      return Promise.resolve({ kind: 'file_limit' });
    return run(JSON.stringify({ create: format }) + '\n', Buffer.from(content), controls);
  };
  return Object.assign(convert, { create });
}
