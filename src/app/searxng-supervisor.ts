import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

type SearchProcess = Pick<ChildProcess, 'kill'> & {
  once(event: 'exit' | 'error', listener: () => void): unknown;
};

async function probe() {
  const response = await fetch('http://127.0.0.1:8888/healthz', {
    redirect: 'error',
    signal: AbortSignal.timeout(1800),
  });
  return response.ok && (await response.text()) === 'OK';
}

/** У поиска своя готовность. Его запуск и отказ не задерживают очередь бота. */
export function superviseSearch(options: {
  enabled: boolean;
  launch?: (dir: string) => SearchProcess;
  probe?: () => Promise<boolean>;
  checkMs?: number;
  retryMs?: number;
}) {
  if (!options.enabled) return;
  let ready = false;
  const stopping = new AbortController();
  const launch =
    options.launch ??
    ((dir: string) =>
      spawn('/usr/local/bin/penek-search', [], { cwd: dir, env: {}, stdio: 'ignore' }));
  const sleep = (ms: number, signal: AbortSignal) =>
    delay(ms, undefined, { signal }).catch(() => undefined);
  async function monitor(dir: string) {
    const process = launch(dir);
    const finished = new AbortController();
    const done = Promise.withResolvers<void>();
    const exit = () => {
      finished.abort();
      done.resolve();
    };
    process.once('exit', exit);
    process.once('error', exit);
    const signal = AbortSignal.any([finished.signal, stopping.signal]);
    let misses = 0;
    let checks = 0;
    while (!signal.aborted) {
      await sleep(options.checkMs ?? 5000, signal);
      if (signal.aborted) break;
      ready = await (options.probe ?? probe)().catch(() => false);
      if (ready) {
        misses = 0;
        checks++;
      } else if (++misses >= 3) break;
    }
    ready = false;
    if (!finished.signal.aborted) {
      process.kill('SIGTERM');
      await sleep(2000, finished.signal);
      if (!finished.signal.aborted) process.kill('SIGKILL');
    }
    await done.promise;
    return checks;
  }
  async function run() {
    let failures = 0;
    while (!stopping.signal.aborted) {
      let dir: string | undefined;
      try {
        dir = await mkdtemp('/tmp/penek-search-');
        if (stopping.signal.aborted) break;
        const checks = await monitor(dir);
        if (checks >= 6) failures = 0;
      } catch {
        // Отказ запуска не меняет доступность основного процесса и не раскрывает пути.
      } finally {
        ready = false;
        if (dir) await rm(dir, { force: true, recursive: true }).catch(() => undefined);
      }
      if (stopping.signal.aborted) break;
      // В частности, неподходящее ядро или занятый порт не создают быстрой петли перезапуска.
      await sleep(
        Math.min(60000, (options.retryMs ?? 2000) * 2 ** Math.min(failures++, 5)),
        stopping.signal,
      );
    }
  }
  const done = run();
  return {
    ready: () => ready,
    close() {
      stopping.abort();
      return done;
    },
  };
}
