import { maxDocumentBytes } from '../contracts/message-document';

export const conversionTimeoutMs = 60_000;
export const inputHeaderLimit = 8 * 1024 * 1024;
export const internalFileLimit = 64 * 1024 * 1024;
export type WorkerKind = 'read' | 'convert';

export const workerLimits = {
  read: {
    memoryKiB: 256 * 1024,
    input: maxDocumentBytes,
    output: 12 * 1024 * 1024,
    timeMs: 16_000,
  },
  convert: {
    memoryKiB: 512 * 1024,
    input: internalFileLimit + inputHeaderLimit + 1,
    output: 96 * 1024 * 1024,
    timeMs: conversionTimeoutMs,
  },
} as const;
