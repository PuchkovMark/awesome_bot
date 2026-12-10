import { maxDocumentBytes } from '../contracts/message-document';

export const readerImage = 'awesome-bot-document-reader:112';
export const conversionImage = 'awesome-bot-document-converter:127';
export const conversionTimeoutMs = 60_000;
export const inputHeaderLimit = 8 * 1024 * 1024;
export const internalFileLimit = 64 * 1024 * 1024;
export type WorkerKind = 'read' | 'convert';

export const workerLimits = {
  read: { input: maxDocumentBytes, output: 12 * 1024 * 1024, timeMs: 16_000 },
  convert: {
    input: internalFileLimit + inputHeaderLimit + 1,
    output: 96 * 1024 * 1024,
    timeMs: conversionTimeoutMs,
  },
} as const;

export function workerArgs(kind: WorkerKind, name: string) {
  const converting = kind === 'convert';
  return [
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
    converting ? '512m' : '256m',
    ...(converting ? ['--memory-swap', '512m'] : []),
    '--pids-limit',
    '64',
    '--cpus',
    '1',
    '--tmpfs',
    converting
      ? '/tmp:rw,noexec,nosuid,nodev,size=128m,mode=1777'
      : '/tmp:rw,noexec,nosuid,size=32m,mode=1777',
    converting ? conversionImage : readerImage,
  ];
}
