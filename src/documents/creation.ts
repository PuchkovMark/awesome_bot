import {
  createdFileTypes,
  maxDocumentBytes,
  type CreatedFormat,
  type DocumentOutput,
} from '../contracts/message-document';

import type { DocumentConverter, OfficeCreator, OfficeFormat } from './converter';

export type TableCell = string | number | boolean | null;
export interface TableContent {
  readonly headers: readonly string[];
  readonly rows: readonly TableCell[][];
}
function tableContent(data: unknown): data is TableContent {
  if (!data || typeof data !== 'object' || !('headers' in data) || !('rows' in data)) return false;
  const { headers, rows } = data;
  return (
    Array.isArray(headers) &&
    headers.length > 0 &&
    headers.every((h) => typeof h === 'string') &&
    Array.isArray(rows) &&
    rows.every(
      (row) =>
        Array.isArray(row) &&
        row.length === headers.length &&
        row.every(
          (cell) =>
            cell === null ||
            typeof cell === 'string' ||
            typeof cell === 'boolean' ||
            (typeof cell === 'number' && Number.isFinite(cell)),
        ),
    )
  );
}
export type CreationResult =
  | { kind: 'ready'; file: DocumentOutput }
  | { kind: 'invalid' | 'file_limit' | 'unavailable' | 'cancelled' | 'quota_exhausted' };
function csvCell(cell: TableCell) {
  const value = String(cell ?? '');
  return /[,"\r\n]/u.test(value) ? '"' + value.replaceAll('"', '""') + '"' : value;
}
export function buildCreatedFile(
  format: Extract<CreatedFormat, 'json' | 'csv' | 'txt'>,
  content: string,
): CreationResult {
  let data: unknown;
  if (format === 'txt') {
    if (!content.trim() || !content.isWellFormed() || content.includes('\0'))
      return { kind: 'invalid' };
  } else {
    try {
      data = JSON.parse(content);
    } catch {
      return { kind: 'invalid' };
    }
  }
  let value = content;
  if (format === 'csv') {
    if (!tableContent(data)) return { kind: 'invalid' };
    value =
      [data.headers, ...data.rows].map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
  }
  if (Buffer.byteLength(value) > maxDocumentBytes) return { kind: 'file_limit' };
  return {
    kind: 'ready',
    file: { name: createdFileTypes[format].name, bytes: Buffer.from(value) },
  };
}

export async function createOfficeFile(
  format: OfficeFormat,
  content: string,
  create: OfficeCreator,
  controls: Parameters<DocumentConverter>[2],
): Promise<CreationResult> {
  let data: unknown;
  try {
    data = JSON.parse(content);
  } catch {
    return { kind: 'invalid' };
  }
  if (format === 'xlsx') {
    if (!tableContent(data)) return { kind: 'invalid' };
  } else if (
    !data ||
    typeof data !== 'object' ||
    !('blocks' in data) ||
    !Array.isArray(data.blocks) ||
    !data.blocks.length ||
    !data.blocks.every(
      (b: unknown) =>
        !!b &&
        typeof b === 'object' &&
        'kind' in b &&
        (b.kind === 'heading' || b.kind === 'paragraph') &&
        'text' in b &&
        typeof b.text === 'string',
    ) ||
    !data.blocks.some((b: { text: string }) => b.text.trim())
  )
    return { kind: 'invalid' };
  const result = await create(format, content, controls);
  if (result.kind === 'converted') {
    const file = result.files.find((f) => f.name === createdFileTypes[format].name);
    if (file?.bytes.length && file.bytes.length <= maxDocumentBytes) return { kind: 'ready', file };
    if (file || result.errors[format] === 'file_limit') return { kind: 'file_limit' };
  }
  return {
    kind:
      result.kind === 'cancelled' ||
      result.kind === 'file_limit' ||
      result.kind === 'quota_exhausted'
        ? result.kind
        : 'unavailable',
  };
}
