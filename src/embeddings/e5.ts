import { dirname, extname, join } from 'node:path';
import { fork, type ChildProcess } from 'node:child_process';

export const embeddingVersion = 'multilingual-e5-small@614241f6/fp32/mean-chunks-v1';
export type EmbeddingKind = 'query' | 'passage';
export interface HistoryEncoder {
  encode(kind: EmbeddingKind, texts: readonly string[]): Promise<Float32Array[]>;
}
interface Job {
  kind: EmbeddingKind;
  texts: readonly string[];
  resolve: (result: Float32Array[]) => void;
  reject: (error: Error) => void;
}
// Один экземпляр модели на приложение. Запросы обходят очередь фоновых пачек.
export function localHistoryEncoder(directory: string) {
  let worker: ChildProcess | undefined;
  let active: Job | undefined;
  let closed = false;
  const pending: Job[] = [];
  const unavailable = () => new Error('history_model_unavailable');
  function next() {
    if (closed || active || !pending.length) return;
    const priority = pending.findIndex((job) => job.kind === 'query');
    active = pending.splice(priority < 0 ? 0 : priority, 1)[0]!;
    try {
      if (!worker) {
        const filename = import.meta.filename;
        const instance = fork(join(dirname(filename), 'worker' + extname(filename)), [directory], {
          execArgv: [],
          env: {},
          serialization: 'advanced',
          stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
        });
        worker = instance;
        instance.on('message', (result: Float32Array[] | null) => {
          if (worker !== instance) return;
          if (result) active?.resolve(result);
          else active?.reject(unavailable());
          active = undefined;
          next();
        });
        function disconnected() {
          if (worker !== instance) return;
          worker = undefined;
          active?.reject(unavailable());
          active = undefined;
          next();
        }
        instance.on('error', disconnected);
        instance.on('exit', disconnected);
      }
      worker.send({ kind: active.kind, texts: active.texts });
    } catch {
      active.reject(unavailable());
      active = undefined;
      next();
    }
  }
  return {
    encode(kind: EmbeddingKind, texts: readonly string[]) {
      if (closed) return Promise.reject<Float32Array[]>(unavailable());
      if (!texts.length) return Promise.resolve<Float32Array[]>([]);
      return new Promise<Float32Array[]>((resolve, reject) => {
        pending.push({ kind, texts, resolve, reject });
        next();
      });
    },
    async close() {
      closed = true;
      for (const job of pending.splice(0)) job.reject(unavailable());
      active?.reject(unavailable());
      active = undefined;
      const terminating = worker;
      worker = undefined;
      if (terminating && terminating.exitCode === null && terminating.signalCode === null) {
        await new Promise<void>((resolve) => {
          terminating.once('exit', () => resolve());
          terminating.kill();
        });
      }
    },
  };
}
