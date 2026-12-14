import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { workerLimits, type WorkerKind } from './worker-policy';

export type WorkerStatus =
  'ok' | 'unavailable' | 'timeout' | 'limit' | 'cancelled' | 'quota_exhausted';

interface Controls {
  signal: AbortSignal;
  timeMs: number;
  start?: () => boolean | 'quota_exhausted';
}

interface Result {
  status: WorkerStatus;
  output: Buffer;
}

// Контракт запуска закрыт. Ни входной файл, ни настройки установки не определяют путь
// программы, её аргументы, окружение или адрес службы.
const launcher = '/usr/local/bin/document-worker';
const empty = (status: WorkerStatus): Result => ({ status, output: Buffer.alloc(0) });

export async function requestWorker(
  kind: WorkerKind,
  header: string,
  bytes: Uint8Array,
  controls: Controls,
): Promise<Result> {
  if (kind !== 'read' && kind !== 'convert') return empty('unavailable');
  const limits = workerLimits[kind];
  if (controls.signal.aborted) return empty('cancelled');
  if (Buffer.byteLength(header) + bytes.byteLength > limits.input) return empty('limit');
  if (!Number.isFinite(controls.timeMs) || controls.timeMs < 1) return empty('timeout');
  const timeout = AbortSignal.timeout(Math.min(Math.floor(controls.timeMs), limits.timeMs));
  const signal = AbortSignal.any([controls.signal, timeout]);
  const interruption = () => (controls.signal.aborted ? 'cancelled' : 'timeout');
  let directory: string | undefined;
  try {
    directory = await mkdtemp('/tmp/penek-document-');
    if (signal.aborted) return empty(interruption());
    const cwd = directory;
    return await new Promise<Result>((resolve) => {
      const child = spawn(launcher, [kind], {
        cwd,
        env: {},
        stdio: ['pipe', 'pipe', 'ignore', 'pipe'],
      });
      const chunks: Buffer[] = [];
      let length = 0;
      let stopped: WorkerStatus | undefined;
      let started = false;
      const stop = (status: WorkerStatus) => {
        stopped ??= status;
        child.kill('SIGKILL');
      };
      const abort = () => stop(interruption());
      signal.addEventListener('abort', abort, { once: true });
      child.on('error', () => {
        stopped ??= 'unavailable';
      });
      const { stdin, stdout } = child;
      const readyPipe = child.stdio[3];
      if (!stdin || !stdout || !readyPipe) {
        stop('unavailable');
        signal.removeEventListener('abort', abort);
        resolve(empty('unavailable'));
        return;
      }
      // Ядро ограничивает адресное пространство, данные и CPU, создание процессов
      // запрещено. Дополнительно проверяем потоки и резидентные страницы JVM и Writer.
      const monitor = setInterval(() => {
        if (!child.pid || stopped || child.exitCode !== null) return;
        try {
          const status = readFileSync('/proc/' + child.pid + '/status', 'utf8');
          const threads = Number(/^Threads:\s+(\d+)/mu.exec(status)?.[1]);
          const memory = Number(/^VmHWM:\s+(\d+)/mu.exec(status)?.[1]);
          if (threads > 64 || memory > limits.memoryKiB) stop('limit');
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') stop('unavailable');
        }
      }, 100);
      stdin.on('error', () => {});
      readyPipe.on('error', () => stop('unavailable'));
      readyPipe.once('data', (ready: Buffer) => {
        if (signal.aborted || stopped) return;
        if (ready.toString() !== '1') return stop('unavailable');
        try {
          const allowed = controls.start?.() ?? true;
          if (allowed !== true) return stop(allowed === false ? 'cancelled' : allowed);
          if (signal.aborted) return abort();
          started = true;
          if (header) stdin.write(header);
          stdin.end(bytes);
        } catch {
          stop('unavailable');
        }
      });
      stdout.on('error', () => stop('unavailable'));
      stdout.on('data', (chunk: Buffer) => {
        if (stopped) return;
        if (length + chunk.length > limits.output) return stop('limit');
        length += chunk.length;
        chunks.push(chunk);
      });
      child.once('close', (code, reason) => {
        clearInterval(monitor);
        signal.removeEventListener('abort', abort);
        if (!started) return resolve(empty(stopped ?? 'unavailable'));
        const status = stopped ?? (code === 0 ? 'ok' : reason ? 'limit' : 'unavailable');
        resolve({ status, output: Buffer.concat(chunks, length) });
      });
    });
  } catch {
    return empty('unavailable');
  } finally {
    if (directory) await rm(directory, { recursive: true, force: true });
  }
}
