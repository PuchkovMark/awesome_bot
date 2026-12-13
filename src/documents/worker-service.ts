import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { promisify } from 'node:util';
import { workerArgs, workerLimits } from './worker-policy';

const exec = promisify(execFile);

async function serve(req: IncomingMessage, res: ServerResponse, shutdown: AbortSignal) {
  const kind = req.url === '/read' ? 'read' : req.url === '/convert' ? 'convert' : undefined;
  const length = Number(req.headers['content-length']);
  if (
    !kind ||
    req.method !== 'POST' ||
    !Number.isSafeInteger(length) ||
    length < 1 ||
    length > workerLimits[kind].input
  ) {
    res.writeHead(400, { Connection: 'close' }).end();
    return;
  }
  const limits = workerLimits[kind];
  const disconnected = new AbortController();
  const timeout = AbortSignal.timeout(limits.timeMs);
  const signal = AbortSignal.any([shutdown, timeout, disconnected.signal]);
  const name = 'awesome-doc-' + randomUUID();
  res.once('close', () => disconnected.abort());
  res.once('error', () => disconnected.abort());
  req.once('error', () => disconnected.abort());
  let status = 'unavailable';
  try {
    await exec('docker', ['create', ...workerArgs(kind, name)], { signal });
    // The bot checks its current permission and quota after Docker has prepared the worker.
    res.writeContinue();
    if (!req.readableLength) await once(req, 'readable', { signal });
    signal.throwIfAborted();
    if (!req.readableLength) throw new Error('empty input');
    const child = spawn('docker', ['start', '-ai', name], {
      signal,
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    const exited = once(child, 'close');
    child.stdin.on('error', () => {});
    res.writeHead(200, { Trailer: 'worker-status', 'Content-Type': 'application/octet-stream' });
    let size = 0;
    child.stdout.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > limits.output) {
        status = 'limit';
        child.kill('SIGKILL');
      } else if (!res.write(chunk)) {
        child.stdout.pause();
      }
    });
    res.on('drain', () => child.stdout.resume());
    req.pipe(child.stdin);
    const [code] = await exited;
    if (status !== 'limit')
      status =
        code === 0 ? 'ok' : code === 124 ? 'timeout' : code === 137 ? 'limit' : 'unavailable';
  } catch {
    if (timeout.aborted) status = 'timeout';
  } finally {
    if (!res.destroyed) {
      if (res.headersSent) res.addTrailers({ 'worker-status': status });
      else res.writeHead(503, { Connection: 'close' });
      res.end();
    }
    await exec('docker', ['rm', '-f', name], { timeout: 5000 }).catch(() => {});
  }
}

export function documentWorkerServer(shutdown: AbortSignal, handle = serve) {
  const server = createServer((_req, res) => res.writeHead(400, { Connection: 'close' }).end());
  let conversions = Promise.resolve();
  server.on('checkContinue', (req, res) => {
    async function run() {
      if (res.destroyed) return;
      if (shutdown.aborted) {
        res.destroy();
        return;
      }
      try {
        await handle(req, res, shutdown);
      } catch {
        res.destroy();
      }
    }
    // Один конвертер на установку, в том числе при смене процесса клиента.
    if (req.method === 'POST' && req.url === '/convert') conversions = conversions.then(run);
    else
      run().catch(() => {
        res.destroy();
      });
  });
  server.headersTimeout = 10_000;
  return server;
}

if (import.meta.main) {
  if (process.env.LISTEN_FDS !== '1' || process.env.LISTEN_PID !== String(process.pid))
    throw new Error('The document worker requires one systemd activation socket');
  const shutdown = new AbortController();
  const server = documentWorkerServer(shutdown.signal);
  server.listen({ fd: 3 });
  function stop() {
    shutdown.abort();
    server.close();
  }
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
}
