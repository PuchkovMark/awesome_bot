import { existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { test, expect, vi } from 'vitest';
import { maxDocumentBytes } from '../src/contracts/message-document';
import { requestWorker } from '../src/documents/local-worker';
import { createDocumentConverter } from '../src/documents/converter';
import type { WorkerKind } from '../src/documents/worker-policy';

const installed = existsSync('/usr/local/bin/document-worker');
const controls = () => ({
  signal: AbortSignal.timeout(5000),
  timeMs: 5000,
  start: vi.fn(() => true as const),
});
const source = { name: 'doc.txt', bytes: Buffer.from('Проверка') };

test('проверяет операцию, объём, срок и отмену до допуска к данным и квоте', async () => {
  const options = controls();
  const request = (kind: WorkerKind, bytes: Buffer, extra = {}) =>
    requestWorker(kind, '', bytes, { ...options, ...extra });
  expect((await request('other' as WorkerKind, source.bytes)).status).toBe('unavailable');
  expect((await request('read', Buffer.alloc(maxDocumentBytes + 1))).status).toBe('limit');
  expect((await request('convert', source.bytes, { timeMs: 0 })).status).toBe('timeout');
  expect((await request('convert', source.bytes, { signal: AbortSignal.abort() })).status).toBe(
    'cancelled',
  );
  expect(options.start).not.toHaveBeenCalled();
});

test.skipIf(installed)(
  'без локальной защиты не списывает квоту и не запускает запасную обработку',
  async () => {
    const options = controls();
    expect((await requestWorker('convert', '', source.bytes, options)).status).toBe('unavailable');
    expect(options.start).not.toHaveBeenCalled();
  },
);

test.runIf(installed)(
  'отказ в квоте и отмена после допуска завершают процесс и удаляют профиль',
  async () => {
    const profiles = async () =>
      (await readdir('/tmp')).filter((name) => name.startsWith('penek-document-'));
    const before = await profiles();
    const options = controls();
    const start = vi.fn(() => 'quota_exhausted' as const);
    const converter = createDocumentConverter();
    expect(await converter(source, { formats: ['pdf'] }, { ...options, start })).toEqual({
      kind: 'quota_exhausted',
    });
    expect(start).toHaveBeenCalledOnce();
    const controller = new AbortController();
    const run = converter(
      source,
      { formats: ['pdf'] },
      {
        ...options,
        signal: controller.signal,
        start: () => {
          setTimeout(() => controller.abort(), 20);
          return true;
        },
      },
    );
    expect(await run).toEqual({ kind: 'cancelled' });
    expect(await profiles()).toEqual(before);
  },
);

test.runIf(installed)(
  'повторные преобразования одной установки допускаются по очереди',
  async () => {
    const converter = createDocumentConverter();
    const order: string[] = [];
    const first = converter(
      source,
      { formats: ['docx'] },
      {
        ...controls(),
        start: () => {
          order.push('start1');
          return true;
        },
      },
    ).then((result) => {
      order.push('done1');
      return result;
    });
    const second = converter(
      source,
      { formats: ['docx'] },
      {
        ...controls(),
        start: () => {
          order.push('start2');
          return true;
        },
      },
    );
    expect((await first).kind).toBe('converted');
    expect((await second).kind).toBe('converted');
    expect(order).toEqual(['start1', 'done1', 'start2']);
  },
);
