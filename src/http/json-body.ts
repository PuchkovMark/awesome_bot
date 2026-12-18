import type { IncomingMessage } from 'node:http';
import type { WebFailureReason } from '../logger/types';

export class WebError extends Error {
  readonly status: number;
  readonly reason: WebFailureReason;
  readonly logReason: WebFailureReason;
  constructor(status: number, reason: WebFailureReason, logReason: WebFailureReason = reason) {
    super(reason);
    this.status = status;
    this.reason = reason;
    this.logReason = logReason;
  }
}

export async function readBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  if (request.headers['content-type']?.split(';')[0]?.trim() !== 'application/json')
    throw new WebError(415, 'invalid_content_type');
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of request.iterator({ destroyOnReturn: false })) {
    const chunk = Buffer.from(part);
    size += chunk.length;
    if (size > 32_768) throw new WebError(413, 'request_too_large');
    parts.push(chunk);
  }
  try {
    const obj: unknown = JSON.parse(Buffer.concat(parts).toString('utf8'));
    if (obj && typeof obj === 'object' && !Array.isArray(obj))
      return obj as Record<string, unknown>;
  } catch {
    /* Одинаковый ответ на нечитаемое тело. */
  }
  throw new WebError(400, 'invalid_request');
}
