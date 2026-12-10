import { request } from 'node:http';
import { workerLimits, type WorkerKind } from './worker-policy';

export type WorkerStatus =
  'ok' | 'unavailable' | 'timeout' | 'limit' | 'cancelled' | 'quota_exhausted';
interface SocketControls {
  signal: AbortSignal;
  timeMs: number;
  start?: () => boolean | 'quota_exhausted';
}

export function requestWorker(
  socketPath: string,
  kind: WorkerKind,
  header: string,
  bytes: Uint8Array,
  controls: SocketControls,
): Promise<{ status: WorkerStatus; output: Buffer }> {
  const limits = workerLimits[kind];
  const length = Buffer.byteLength(header) + bytes.byteLength;
  const empty = (status: WorkerStatus) => ({ status, output: Buffer.alloc(0) });
  if (controls.signal.aborted) return Promise.resolve(empty('cancelled'));
  if (length > limits.input) return Promise.resolve(empty('limit'));
  if (controls.timeMs < 1) return Promise.resolve(empty('timeout'));
  const timeout = AbortSignal.timeout(Math.min(Math.floor(controls.timeMs), limits.timeMs));
  const signal = AbortSignal.any([controls.signal, timeout]);
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let count = 0;
    let settled = false;
    function finish(status: WorkerStatus) {
      if (settled) return;
      settled = true;
      resolve({ status, output: Buffer.concat(chunks, count) });
    }
    function interrupted() {
      finish(controls.signal.aborted ? 'cancelled' : timeout.aborted ? 'timeout' : 'unavailable');
    }
    const client = request(
      {
        socketPath,
        path: '/' + kind,
        method: 'POST',
        agent: false,
        signal,
        headers: { Expect: '100-continue', 'Content-Length': length },
      },
      (response) => {
        if (response.statusCode !== 200) {
          response.resume();
          return interrupted();
        }
        response.on('data', (chunk: Buffer) => {
          if (count + chunk.length > limits.output) {
            finish('limit');
            client.destroy();
            return;
          }
          chunks.push(chunk);
          count += chunk.length;
        });
        response.once('error', interrupted);
        response.once('end', () => {
          const status = response.trailers['worker-status'];
          if (status === 'ok' || status === 'limit' || status === 'timeout') finish(status);
          else interrupted();
        });
      },
    );
    client.once('error', interrupted);
    client.once('continue', () => {
      try {
        if (signal.aborted) return interrupted();
        const allowed = controls.start?.() ?? true;
        if (allowed !== true) {
          finish(allowed === 'quota_exhausted' ? allowed : 'cancelled');
          client.destroy();
          return;
        }
        if (header) client.write(header);
        client.end(bytes);
      } catch {
        finish('unavailable');
        client.destroy();
      }
    });
    client.flushHeaders();
  });
}
