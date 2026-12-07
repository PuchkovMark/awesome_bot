import {
  createdFileTypes,
  maxDocumentBytes,
  type CreatedFormat,
  type DocumentOutput,
} from '../contracts/message-document';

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
export function buildCreatedFile(format: CreatedFormat, content: string): CreationResult {
  let data: unknown;
  try {
    data = JSON.parse(content);
  } catch {
    return { kind: 'invalid' };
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
