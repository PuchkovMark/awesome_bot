import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import {
  maxDocumentBytes,
  type DocumentFile,
  type DocumentOutput,
} from '../contracts/message-document';

import {
  conversionTimeoutMs,
  inputHeaderLimit,
  internalFileLimit,
  workerArgs,
  workerLimits,
} from './worker-policy';
import { requestWorker } from './worker-socket';
export { conversionImage, conversionTimeoutMs } from './worker-policy';
const outputLimit = workerLimits.convert.output;
const execute = promisify(execFile);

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

async function removeContainer(container: string) {
  try {
    await execute('docker', ['rm', '-f', container], { timeout: 5000 });
  } catch {
    // Контейнер также имеет собственный тайм-аут и фиксированное имя на установку.
  }
}

async function exchange(
  container: string,
  header: string,
  bytes: Uint8Array,
  cancellation: AbortSignal,
  timeout: AbortSignal,
): Promise<ConversionResult> {
  return new Promise((resolve) => {
    const signal = AbortSignal.any([cancellation, timeout]);
    const child = spawn('docker', ['start', '-ai', container], {
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    const chunks: Buffer[] = [];
    let size = 0;
    let limited = false;
    const stop = () => child.kill('SIGKILL');
    signal.addEventListener('abort', stop, { once: true });
    child.stdin.on('error', () => {});
    child.stdout.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > outputLimit) {
        limited = true;
        stop();
      } else {
        chunks.push(chunk);
      }
    });
    child.once('error', () => {
      signal.removeEventListener('abort', stop);
      resolve({ kind: 'unavailable' });
    });
    child.once('close', (code) => {
      signal.removeEventListener('abort', stop);
      if (cancellation.aborted) return resolve({ kind: 'cancelled' });
      const interruption =
        timeout.aborted || code === 124
          ? 'timeout'
          : limited || code === 137
            ? 'package_limit'
            : code !== 0
              ? 'unavailable'
              : undefined;
      try {
        resolve(unpackConversion(Buffer.concat(chunks), interruption));
      } catch {
        resolve({ kind: interruption ?? 'invalid' });
      }
    });
    if (signal.aborted) stop();
    else {
      child.stdin.write(header);
      child.stdin.end(bytes);
    }
  });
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

export function createDocumentConverter(installation: string = randomUUID(), socketPath?: string) {
  const container =
    'awesome-bot-convert-' + createHash('sha256').update(installation).digest('hex').slice(0, 24);
  let tail = Promise.resolve();
  async function run(
    header: string,
    bytes: Uint8Array,
    controls: Parameters<DocumentConverter>[2],
  ): Promise<ConversionResult> {
    const previous = tail;
    const turn = Promise.withResolvers<void>();
    tail = previous.then(() => turn.promise);
    let created: string | undefined;
    try {
      if (!(await waitForTurn(previous, controls.signal))) return { kind: 'cancelled' };
      const timeMs = Math.min(conversionTimeoutMs, Math.floor(controls.timeMs));
      if (timeMs < 1) return { kind: 'timeout' };
      if (socketPath) {
        const result = await requestWorker(socketPath, 'convert', header, bytes, {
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
      }
      const timeout = AbortSignal.timeout(timeMs);
      const { stdout } = await execute('docker', ['create', ...workerArgs('convert', container)], {
        timeout: timeMs,
      });
      const id = stdout.trim();
      if (!/^[a-f0-9]{64}$/u.test(id)) return { kind: 'unavailable' };
      created = id;
      if (controls.signal.aborted) return { kind: 'cancelled' };
      if (timeout.aborted) return { kind: 'timeout' };
      const allowed = controls.start();
      if (allowed !== true) return { kind: allowed === false ? 'cancelled' : allowed };
      return await exchange(created, header, bytes, controls.signal, timeout);
    } catch {
      return { kind: controls.signal.aborted ? 'cancelled' : 'unavailable' };
    } finally {
      if (created) await removeContainer(created);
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
