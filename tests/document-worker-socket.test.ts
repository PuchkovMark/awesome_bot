import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { maxDocumentBytes } from '../src/contracts/message-document';
import { createDocumentConverter } from '../src/documents/converter';
import { readDocument } from '../src/documents/reader';
import { documentWorkerServer } from '../src/documents/worker-service';
import { requestWorker } from '../src/documents/worker-socket';

async function fixture(server: Server) {
  const directory = await mkdtemp(join(tmpdir(), 'awesome-worker-'));
  const path = join(directory, 'worker.sock');
  server.listen(path);
  await once(server, 'listening');
  return {
    path,
    async close() {
      server.closeAllConnections();
      await new Promise<void>((done) => {
        server.close(() => done());
      });
      await rm(directory, { recursive: true, force: true });
    },
  };
}

const file = { name: 'example.docx', bytes: Buffer.from('PK\x03\x04example') };

test('отказ в квоте после подготовки сохраняет файл у бота', async () => {
  let received = 0;
  const server = createServer();
  server.on('checkContinue', (req, res) => {
    res.writeContinue();
    req.on('data', (data: Buffer) => {
      received += data.length;
    });
  });
  const f = await fixture(server);
  try {
    const start = vi.fn(() => 'quota_exhausted' as const);
    expect(
      await createDocumentConverter('test', f.path)(
        file,
        { formats: ['pdf'] },
        { start, signal: AbortSignal.timeout(5000), timeMs: 5000 },
      ),
    ).toEqual({ kind: 'quota_exhausted' });
    expect(start).toHaveBeenCalledTimes(1);
    expect(received).toBe(0);
  } finally {
    await f.close();
  }
});

test('отмена до готовности и отсутствие сокета не расходуют квоту', async () => {
  const server = createServer();
  const abort = new AbortController();
  server.on('checkContinue', () => abort.abort());
  const f = await fixture(server);
  const start = vi.fn(() => true);
  try {
    expect(
      (
        await requestWorker(f.path, 'convert', '{}\n', file.bytes, {
          start,
          timeMs: 2000,
          signal: abort.signal,
        })
      ).status,
    ).toBe('cancelled');
    expect(
      (
        await requestWorker(f.path + '.missing', 'convert', '{}\n', file.bytes, {
          start,
          timeMs: 2000,
          signal: AbortSignal.timeout(2000),
        })
      ).status,
    ).toBe('unavailable');
    expect(start).not.toHaveBeenCalled();
    expect(
      await readDocument(
        { name: 'local.txt', bytes: Buffer.from('локально') },
        AbortSignal.timeout(2000),
        f.path + '.missing',
      ),
    ).toMatchObject({ kind: 'read' });
  } finally {
    await f.close();
  }
});

test('сервер отклоняет неизвестную операцию и превышение размера до запуска обработчика', async () => {
  const f = await fixture(documentWorkerServer(new AbortController().signal));
  try {
    const { request } = await import('node:http');
    for (const [path, length] of [
      ['/other', 1],
      ['/read', maxDocumentBytes + 1],
    ] as const) {
      const status = await new Promise((resolve, reject) => {
        const client = request(
          {
            socketPath: f.path,
            path,
            method: 'POST',
            headers: { expect: '100-continue', 'content-length': length },
          },
          (res) => {
            res.resume();
            resolve(res.statusCode);
            client.destroy();
          },
        );
        client.on('error', reject);
        client.flushHeaders();
      });
      expect(status).toBe(400);
    }
  } finally {
    await f.close();
  }
});

test('два клиента используют один конвертер по очереди до завершения очистки', async () => {
  const release = Promise.withResolvers<void>();
  const bothRequests = Promise.withResolvers<void>();
  let arrivals = 0;
  let calls = 0;
  const server = documentWorkerServer(new AbortController().signal, async (req, res) => {
    calls++;
    res.writeContinue();
    for await (const chunk of req) expect(chunk.length).toBeGreaterThan(0);
    res.writeHead(200, { Trailer: 'worker-status' });
    res.write('done');
    res.addTrailers({ 'worker-status': 'ok' });
    res.end();
    if (calls === 1) await release.promise;
  });
  server.on('checkContinue', () => {
    if (++arrivals === 2) bothRequests.resolve();
  });
  const f = await fixture(server);
  const run = () =>
    requestWorker(f.path, 'convert', '{}\n', file.bytes, {
      signal: AbortSignal.timeout(5000),
      timeMs: 5000,
    });
  try {
    expect((await run()).status).toBe('ok');
    const pending = run();
    await bothRequests.promise;
    expect(calls).toBe(1);
    release.resolve();
    expect((await pending).status).toBe('ok');
    expect(calls).toBe(2);
  } finally {
    release.resolve();
    await f.close();
  }
});
